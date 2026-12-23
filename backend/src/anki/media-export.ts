import { createHash } from "node:crypto";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Db } from "../db/index.js";
import type { JellyfinClient, JellyfinSession } from "../jellyfin/client.js";
import { loadClip, type Clip } from "../jellyfin/clip.js";
import type { LearningLanguage } from "../languages.js";
import type { TextAnalyzer } from "../lib/analyzer.js";
import { ankiNotes, type AnkiExportOptions, type ExampleScene, type ExportedNote } from "./export.js";
import { buildCollection } from "./package.js";
import { MAX_ZIP_ENTRIES, zipWriter } from "./zip.js";

/** So viele Szenen gleichzeitig, über alle Nutzer: Jellyfin wandelt nebenbei auch für andere um */
const PARALLEL_CLIPS = 2;
/** So lange liegt die fertige Datei bereit */
const KEEP_MS = 12 * 60 * 60 * 1000;
/** Nach so vielen Fehlern in einem Video werden dessen übrige Szenen übersprungen */
const MAX_ITEM_FAILURES = 3;
/** Nach so vielen Fehlern hintereinander, also aus mehreren Videos, liegt es an Jellyfin */
const MAX_FAILURES_IN_A_ROW = 10;
/** Ton und Bild je Szene, dazu die Datenbank und das Verzeichnis der Medien */
const MAX_SCENES = Math.floor((MAX_ZIP_ENTRIES - 2) / 2);

export interface MediaExportStatus {
  state: "running" | "done" | "failed";
  /** Szenen */
  done: number;
  total: number;
  /** Szenen, zu denen Jellyfin nichts geliefert hat */
  missing: number;
  /** Wörter insgesamt und davon ohne Beispielsatz mit Video */
  words: number;
  withoutVideo: number;
  /** Bisherige Größe der Datei */
  bytes: number;
  error: string | null;
}

export interface MediaExportOptions extends Omit<AnkiExportOptions, "preferVideo"> {
  audio: boolean;
  image: boolean;
}

interface Job {
  status: MediaExportStatus;
  abort: AbortController;
  /** Ordner mit der Datei */
  directory: string | null;
  expires: NodeJS.Timeout | null;
  /** Erledigt, sobald der Export fertig ist oder aufgeräumt hat */
  finished: Promise<void>;
}

export class ExportRunningError extends Error {
  constructor() {
    super("An export is already running");
  }
}

/**
 * Anki-Export mit Ton und Bild. Jede Szene dauert etwa eine Sekunde, bei tausenden Wörtern also lange. Deshalb läuft er im
 * Hintergrund, je Nutzer einer, und schreibt gleich auf die Platte. Ein Neustart des Servers bricht ihn ab.
 */
export function createMediaExports(db: Db) {
  const jobs = new Map<number, Job>();
  const limit = limiter(PARALLEL_CLIPS);

  async function discard(userId: number) {
    const job = jobs.get(userId);
    if (!job) return;
    jobs.delete(userId);
    job.abort.abort();
    if (job.expires) clearTimeout(job.expires);
    // Ein laufender Export räumt selbst auf, sobald er den Abbruch bemerkt
    if (job.status.state !== "running") await removeFile(job);
  }

  async function run(userId: number, job: Job, notes: ExportedNote[], language: LearningLanguage, jellyfin: JellyfinAccess, options: MediaExportOptions) {
    const { status } = job;
    let file: FileHandle | null = null;
    try {
      job.directory = await mkdtemp(join(tmpdir(), "watchabulary-anki-"));
      file = await open(join(job.directory, "export.apkg"), "w");
      await writePackage(file, { notes, language, jellyfin, options, status, limit, signal: job.abort.signal, deviceId: `watchabulary-anki-${userId}` });
      await file.close();
      file = null;
      job.abort.signal.throwIfAborted();
      status.state = "done";
    } catch (error) {
      await file?.close().catch(() => {});
      await removeFile(job);
      status.state = "failed";
      status.error = (error as Error).message;
    }
    if (jobs.get(userId) === job) job.expires = setTimeout(() => void discard(userId), KEEP_MS).unref();
  }

  return {
    /** null, wenn es keine Wörter gibt */
    async start(tokenizer: TextAnalyzer, userId: number, jellyfin: JellyfinAccess, options: MediaExportOptions): Promise<MediaExportStatus | null> {
      if (jobs.get(userId)?.status.state === "running") throw new ExportRunningError();
      await discard(userId);
      const status: MediaExportStatus = { state: "running", done: 0, total: 0, missing: 0, words: 0, withoutVideo: 0, bytes: 0, error: null };
      const job: Job = { status, abort: new AbortController(), directory: null, expires: null, finished: Promise.resolve() };
      // Vor dem Lesen der Wörter eintragen, sonst startet ein doppelter Klick zwei
      jobs.set(userId, job);
      let notes: ExportedNote[] = [];
      try {
        notes = await ankiNotes(db, tokenizer, userId, { ...options, preferVideo: true });
      } finally {
        if (notes.length === 0 && jobs.get(userId) === job) jobs.delete(userId);
      }
      if (notes.length === 0) return null;
      status.words = notes.length;
      status.withoutVideo = notes.filter((note) => !note.scene).length;
      status.total = scenesOf(notes).length;
      job.finished = run(userId, job, notes, tokenizer.language, jellyfin, options);
      return status;
    },
    status: (userId: number): MediaExportStatus | null => jobs.get(userId)?.status ?? null,
    /** Pfad der fertigen Datei */
    file(userId: number): string | null {
      const job = jobs.get(userId);
      return job?.status.state === "done" && job.directory ? join(job.directory, "export.apkg") : null;
    },
    /** Abbrechen oder die fertige Datei löschen */
    discard,
    async close() {
      const running = [...jobs.values()];
      await Promise.all([...jobs.keys()].map(discard));
      await Promise.all(running.map((job) => job.finished));
    },
  };
}

export interface JellyfinAccess {
  client: JellyfinClient;
  session: JellyfinSession;
}

async function removeFile(job: Job) {
  if (job.directory) await rm(job.directory, { recursive: true, force: true });
  job.directory = null;
}

/** Mehrere Wörter können im selben Satz stehen, der wird nur einmal geholt. */
const scenesOf = (notes: ExportedNote[]) =>
  [...new Map(notes.flatMap(({ scene }) => (scene ? [[scene.subtitleId, scene] as const] : []))).values()].slice(0, MAX_SCENES);

async function writePackage(
  file: FileHandle,
  { notes, language, jellyfin: { client, session }, options, status, limit, signal, deviceId }: {
    notes: ExportedNote[];
    language: LearningLanguage;
    jellyfin: JellyfinAccess;
    options: MediaExportOptions;
    status: MediaExportStatus;
    limit: Limiter;
    signal: AbortSignal;
    deviceId: string;
  },
) {
  const zip = zipWriter();
  /** Im ZIP heißen die Medien 0, 1, 2 …, ihre Namen stehen in einem Verzeichnis */
  const names: string[] = [];
  const write = async (data: Buffer) => {
    const position = status.bytes;
    status.bytes += data.length;
    await file.write(data, 0, data.length, position);
  };
  const addMedia = async (name: string, content: Buffer) => {
    names.push(name);
    await write(zip.entry(String(names.length - 1), content, { compress: false }));
  };

  const audioTracks = new Map<string, Promise<{ mediaSourceId: string; audioIndex: number | null }>>();
  const trackOf = ({ itemId, mediaSourceId }: ExampleScene) => {
    const key = `${itemId}:${mediaSourceId ?? ""}`;
    let track = audioTracks.get(key);
    if (!track) {
      track = client.mediaSources(session, itemId, language).then((sources) => {
        const source = sources.find((s) => s.id === mediaSourceId) ?? sources[0];
        if (!source) throw new Error("This episode has no video file in Jellyfin");
        return { mediaSourceId: source.id, audioIndex: source.audioIndex };
      });
      audioTracks.set(key, track);
      // Beim nächsten Satz neu versuchen
      track.catch(() => audioTracks.delete(key));
    }
    return track;
  };

  const found = new Map<number, { audio: string; image: string }>();
  const failures = new Map<string, number>();
  let failuresInARow = 0;
  let lastError: Error | null = null;

  async function addScene(scene: ExampleScene) {
    if ((failures.get(scene.itemId) ?? 0) >= MAX_ITEM_FAILURES) {
      status.missing++;
      return;
    }
    let clip: Clip;
    try {
      const { audio, image } = options;
      clip = await loadClip(client, session, deviceId, { ...scene, ...(await trackOf(scene)), audio, image }, signal);
      if (!clip.audio && !clip.image) throw new Error("Jellyfin returned no sound or image for this scene");
    } catch (error) {
      signal.throwIfAborted();
      lastError = error as Error;
      status.missing++;
      failures.set(scene.itemId, (failures.get(scene.itemId) ?? 0) + 1);
      if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) throw error;
      return;
    }
    failuresInARow = 0;
    // Gleiche Stelle, gleicher Name: So legt ein neuer Export die Datei in Anki nicht noch einmal an
    const place = [scene.itemId, scene.mediaSourceId, scene.startTime, scene.endTime].join(":");
    const name = `watchabulary-${createHash("sha1").update(place).digest("hex").slice(0, 16)}`;
    if (clip.audio) await addMedia(`${name}.mp3`, clip.audio);
    if (clip.image) await addMedia(`${name}.jpg`, clip.image);
    found.set(scene.subtitleId, { audio: clip.audio ? `[sound:${name}.mp3]` : "", image: clip.image ? `<img src="${name}.jpg">` : "" });
  }

  const queue = scenesOf(notes).values();
  const stop = new AbortController();
  const worker = async () => {
    for (const scene of queue) {
      if (stop.signal.aborted) return;
      await limit(() => addScene(scene));
      signal.throwIfAborted();
      status.done++;
    }
  };
  const workers = Array.from({ length: PARALLEL_CLIPS }, () =>
    worker().catch((error) => {
      stop.abort();
      throw error;
    }),
  );
  // Erst wenn alle fertig sind, darf die Datei zu
  await Promise.allSettled(workers);
  await Promise.all(workers);
  if (lastError && found.size === 0) throw lastError;

  const withMedia = notes.map((note) => {
    const media = note.scene && found.get(note.scene.subtitleId);
    return media ? { ...note, fields: { ...note.fields, Audio: media.audio, Image: media.image } } : note;
  });
  await write(zip.entry("collection.anki2", buildCollection(withMedia, { ...options, language })));
  await write(zip.entry("media", Buffer.from(JSON.stringify(Object.fromEntries(names.entries())))));
  await write(zip.end());
}

type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

function limiter(max: number): Limiter {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    // Wer fertig ist, gibt seinen Platz direkt weiter
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
