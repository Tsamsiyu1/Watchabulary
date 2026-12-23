import { and, eq, inArray, isNotNull, notInArray } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { BOOK, media, mediaUnits, serverSettings } from "../db/schema.js";
import { JellyfinError, type JellyfinClient, type JellyfinItem, type JellyfinSession, type RemoteSubtitle } from "../jellyfin/client.js";
import { LANGUAGE_NAMES, type LearningLanguage } from "../languages.js";
import type { ImportWith } from "../lib/language-tools.js";
import { isWrittenIn } from "../lib/text-language.js";
import type { SubtitleProvider } from "../subtitle-providers/provider.js";
import type { DeeplClient } from "../translation/deepl.js";
import type { WordProcessor } from "../vocabulary/process-words.js";
import { importJellyfinItem, subtitleQueryFor } from "./import-jellyfin.js";
import { ImportConflictError, WrongLanguageError } from "./import-subtitles.js";

/** off: nichts, tracks: nur Untertitel, die Jellyfin zur Folge schon hat, online: sonst auch im Netz suchen */
export const autoImportModes = ["off", "tracks", "online"] as const;
export type AutoImportMode = (typeof autoImportModes)[number];

/** Schlüssel in server_settings */
const STATE_KEY = "autoImportState";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHECK_EVERY_MS = 15 * MINUTE;
const FIRST_CHECK_MS = MINUTE;
/** Ohne Untertitel: nach einer Stunde wieder, dann immer seltener, nach 30 Tagen nicht mehr */
const MAX_RETRY_MS = 24 * HOUR;
const GIVE_UP_AFTER_MS = 30 * 24 * HOUR;
/** Unter diesem Anteil des Kontingents bleibt DeepL den Lernkarten und Importen von Hand */
const DEEPL_RESERVE = 0.1;
/** So viele Funde aus dem Netz werden höchstens geladen, die Anbieter begrenzen das pro Tag */
const MAX_DOWNLOADS = 2;

interface Waiting {
  name: string;
  season: number | null;
  number: number;
  reason: string;
  /** Zeitpunkte in Millisekunden */
  since: number;
  next: number;
  tries: number;
}

interface SeriesState {
  /**
   * Folgen, um die sich niemand mehr kümmern muss: schon da, als die Serie dazukam, importiert oder aufgegeben. Mit
   * Nummer und ID aus Jellyfin: Die ID ändert sich mit einer besseren Datei, die Nummer mit anderen Metadaten.
   */
  seen: string[];
  /** Nach Nummer der Folge */
  waiting: Record<string, Waiting>;
}

interface State {
  /** Nach media.id */
  series: Record<string, SeriesState>;
  /** Je Sprache die ID, ab der Wörter auf das DeepL-Kontingent warten */
  heldBack: Partial<Record<LearningLanguage, number>>;
}

export interface AutoImportStatus {
  mode: AutoImportMode;
  /** Neue Serien sind von selbst dabei */
  allSeries: boolean;
  /** Alle Serien aus Jellyfin und ob sie dabei sind */
  series: { id: number; title: string; language: LearningLanguage; enabled: boolean }[];
  running: boolean;
  /** Letzte Suche seit dem Start des Servers (ISO 8601) */
  checkedAt: string | null;
  error: string | null;
  /** Neue Folgen, für die es noch keine Untertitel gibt */
  waiting: { mediaId: number; title: string; season: number | null; number: number; name: string; reason: string; nextTry: string }[];
  /** Neue Wörter warten, weil das DeepL-Kontingent knapp ist */
  wordsHeldBack: boolean;
}

export interface AutoImportDeps {
  db: Db;
  importWith: ImportWith;
  words: Pick<WordProcessor, "processNew" | "idle">;
  /** Alles bei jeder Suche neu gelesen, der Admin kann es ändern */
  readonly mode: AutoImportMode;
  /** media.id der Serien, die dabei sind, null = alle, auch spätere */
  readonly selected: readonly number[] | null;
  readonly activeLanguages: readonly LearningLanguage[];
  readonly jellyfin: JellyfinClient | null;
  readonly jellyfinSession: JellyfinSession | null;
  readonly subtitleProviders: SubtitleProvider[];
  readonly deepl: DeeplClient | null;
  onError?: (error: unknown) => void;
  now?: () => number;
}

type Series = { id: number; title: string; type: string; language: LearningLanguage; jellyfinItemId: string };
type NumberedEpisode = JellyfinItem & { episode: number };
interface Connection {
  client: JellyfinClient;
  session: JellyfinSession;
}

const keyOf = (season: number | null, number: number) => `${season ?? ""}x${number}`;

/** Jellyfin antwortet gar nicht oder lehnt den Zugang ab, dann geht es bei den übrigen Serien genauso schief. */
const isJellyfinDown = (error: unknown) => error instanceof JellyfinError && (error.status === undefined || error.status === 401);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type AutoImport = ReturnType<typeof createAutoImport>;

/**
 * Importiert Folgen, die in Jellyfin zu einer Serie aus Watchabulary dazukommen. Was es dort schon gab, als die Serie
 * zum ersten Mal an die Reihe kam, bleibt dem Import von Hand überlassen. Eine gelöschte Folge kommt nicht zurück.
 */
export function createAutoImport(deps: AutoImportDeps) {
  const { db, importWith, words, onError = () => {}, now = Date.now } = deps;
  let work: Promise<void> | null = null;
  let checkedAt: number | null = null;
  let error: string | null = null;
  let stopped = false;
  const timers: ReturnType<typeof setTimeout>[] = [];

  async function readState(): Promise<State> {
    const row = await db.select().from(serverSettings).where(eq(serverSettings.key, STATE_KEY)).get();
    return { series: {}, heldBack: {}, ...(row?.value as Partial<State> | undefined) };
  }

  const saveState = (state: State) =>
    db.transaction(async (tx) => {
      await tx.delete(serverSettings).where(eq(serverSettings.key, STATE_KEY)).run();
      await tx.insert(serverSettings).values({ key: STATE_KEY, value: state }).run();
    });

  const isOn = (id: number) => deps.mode !== "off" && (deps.selected?.includes(id) ?? true);

  async function listSeries(): Promise<Series[]> {
    const rows = await db
      .select({ id: media.id, title: media.title, type: media.type, language: media.language, jellyfinItemId: media.jellyfinItemId })
      .from(media)
      .where(and(isNotNull(media.jellyfinItemId), notInArray(media.type, ["movie", BOOK]), inArray(media.language, [...deps.activeLanguages])))
      .orderBy(media.id)
      .all();
    return rows.map((row) => ({ ...row, jellyfinItemId: row.jellyfinItemId! }));
  }

  /** Ist genug vom Kontingent übrig, um ungefragt etwas davon zu nehmen? */
  async function canTranslate(deepl: DeeplClient): Promise<boolean> {
    // Erst was schon läuft, sonst fehlt es in der Abrechnung
    await words.idle();
    const usage = await deepl.usage().catch(() => null);
    if (!usage) return false;
    if (usage.left === null) return true;
    const limits = [usage.limit, usage.key?.limit].filter((limit) => typeof limit === "number");
    return usage.left > Math.min(...limits) * DEEPL_RESERVE;
  }

  /** Schickt zurückgehaltene Wörter los, sobald wieder Kontingent da ist. */
  async function releaseWords(state: State): Promise<void> {
    const held = Object.entries(state.heldBack) as [LearningLanguage, number][];
    if (!held.length || !deps.deepl || !(await canTranslate(deps.deepl))) return;
    for (const [language, after] of held) await words.processNew(language, after);
    state.heldBack = {};
    await saveState(state);
  }

  /** Untertitel aus der Datei oder daneben, die in der Sprache zuerst, dann die ohne Sprachangabe */
  async function* tracks({ client, session }: Connection, episode: JellyfinItem, language: LearningLanguage) {
    const sources = await client.mediaSources(session, episode.id, language);
    const candidates = sources
      .flatMap((source) => source.subtitles.map((track) => ({ source, track })))
      .filter(({ track }) => track.textBased && track.inLanguage !== false)
      .sort((a, b) => Number(b.track.inLanguage === true) - Number(a.track.inLanguage === true));
    for (const { source, track } of candidates) yield { source, content: await client.subtitle(session, episode.id, source.id, track) };
  }

  /**
   * Untertitel aus dem Netz. Es sieht niemand nach, ob der Fund passt, deshalb zählen nur Treffer über eine eindeutige
   * ID der Serie, keine über den Titel, und nichts maschinell Übersetztes.
   */
  async function* onlineSubtitles({ client, session }: Connection, episode: JellyfinItem, language: LearningLanguage, onProblem: (reason: string) => void) {
    const [source] = await client.mediaSources(session, episode.id, language);
    if (!source) return;
    const query = { ...(await subtitleQueryFor(client, session, episode, language)), title: "", originalTitle: null };
    const places = [
      { search: () => client.searchSubtitles(session, episode.id, language), load: (id: string) => client.remoteSubtitle(session, id, language) },
      ...deps.subtitleProviders
        .filter((provider) => provider.languages.includes(language))
        .map((provider) => ({
          async search() {
            const found = await provider.search(query);
            if (provider.name !== "Jimaku") return found;
            // Jimaku hat je Staffel einen Eintrag und nennt sie nicht: Folge 5 wäre vielleicht die der falschen Staffel
            return (episode.season ?? 1) === 1 && new Set(found.map((entry) => entry.title)).size === 1 ? found : [];
          },
          load: (id: string) => provider.download(id, language),
        })),
    ];
    let downloads = 0;
    for (const { search, load } of places) {
      try {
        const usable = (await search()).filter((entry: RemoteSubtitle) => !entry.forced && !entry.machineTranslated);
        for (const { id } of usable.sort((a, b) => Number(b.hashMatch) - Number(a.hashMatch))) {
          if (downloads++ >= MAX_DOWNLOADS) return;
          yield { source, content: await load(id) };
        }
      } catch (e) {
        // Fällt eine Quelle aus, hat vielleicht die nächste etwas
        onProblem(messageOf(e));
      }
    }
  }

  /** Gibt zurück, warum es nicht ging, null = importiert oder schon da. */
  async function importEpisode(connection: Connection, series: Series, episode: NumberedEpisode, state: State): Promise<string | null> {
    const { language } = series;
    let reason = `No ${LANGUAGE_NAMES[language]} text subtitles`;
    const onNewWords = async (after: number) => {
      const { deepl } = deps;
      if (!deepl || (await canTranslate(deepl))) return words.processNew(language, after);
      state.heldBack[language] = Math.min(after, state.heldBack[language] ?? after);
      await saveState(state);
    };
    const candidates = async function* () {
      yield* tracks(connection, episode, language);
      if (deps.mode === "online") yield* onlineSubtitles(connection, episode, language, (problem) => (reason = problem));
    };
    for await (const { source, content } of candidates()) {
      if (!isWrittenIn(language, content.split("\n"))) continue;
      // In der Zwischenzeit gelöscht: nicht wieder anlegen
      if (!(await db.select({ id: media.id }).from(media).where(eq(media.id, series.id)).get())) return null;
      try {
        // Titel und Art von hier, in Jellyfin können sie inzwischen anders heißen
        await importJellyfinItem(db, importWith, { item: episode, source, content, language, media: { title: series.title, type: series.type } }, onNewWords);
        return null;
      } catch (e) {
        if (e instanceof ImportConflictError) return null;
        if (!(e instanceof WrongLanguageError)) throw e;
      }
    }
    return reason;
  }

  async function checkSeries(connection: Connection, series: Series, state: State, retryNow: boolean): Promise<void> {
    const all = await connection.client.episodes(connection.session, series.jellyfinItemId);
    // Ohne Nummer hat Jellyfin die Folge noch nicht erkannt
    const episodes = all.filter((episode): episode is NumberedEpisode => episode.episode !== null);
    // Vielleicht ist nur gerade das Laufwerk nicht da
    if (!episodes.length) return;
    const keys = new Map(episodes.map((episode) => [keyOf(episode.season, episode.episode), episode]));

    const known = state.series[series.id];
    if (!known) {
      state.series[series.id] = { seen: [...keys].flatMap(([key, { id }]) => [key, id]), waiting: {} };
      return saveState(state);
    }

    const units = await db.select({ season: mediaUnits.season, number: mediaUnits.number, itemId: mediaUnits.jellyfinItemId }).from(mediaUnits).where(eq(mediaUnits.mediaId, series.id)).all();
    const imported = new Set(units.flatMap((unit) => [...(unit.number === null ? [] : [keyOf(unit.season, unit.number)]), ...(unit.itemId ? [unit.itemId] : [])]));
    const seen = new Set(known.seen);
    const done = async (key: string) => {
      known.seen.push(key, keys.get(key)!.id);
      delete known.waiting[key];
      await saveState(state);
    };

    const gone = Object.keys(known.waiting).filter((key) => !keys.has(key));
    for (const key of gone) delete known.waiting[key];
    if (gone.length) await saveState(state);

    for (const [key, episode] of keys) {
      if (stopped || !isOn(series.id)) return;
      if (seen.has(key) || seen.has(episode.id)) continue;
      if (imported.has(key) || imported.has(episode.id)) {
        await done(key);
        continue;
      }
      const earlier = known.waiting[key];
      if (earlier && earlier.next > now() && !retryNow) continue;

      let reason: string | null;
      try {
        reason = await importEpisode(connection, series, episode, state);
      } catch (e) {
        // Auch wenn Jellyfin dabei nicht antwortet: Sonst hielte eine Folge, an der es scheitert, alle anderen auf
        onError(e);
        reason = messageOf(e);
      }
      const since = earlier?.since ?? now();
      if (reason === null || now() - since >= GIVE_UP_AFTER_MS) {
        await done(key);
        continue;
      }
      const tries = (earlier?.tries ?? 0) + 1;
      known.waiting[key] = {
        name: episode.name,
        season: episode.season,
        number: episode.episode,
        reason,
        since,
        next: now() + Math.min(MAX_RETRY_MS, HOUR * 2 ** (tries - 1)),
        tries,
      };
      await saveState(state);
    }
  }

  async function run(retryNow: boolean): Promise<void> {
    const state = await readState();
    await releaseWords(state);
    const { jellyfin: client, jellyfinSession: session } = deps;
    const series = (await listSeries()).filter(({ id }) => isOn(id));

    // Abgeschaltetes und Gelöschtes vergessen: Nach dem Einschalten zählt wieder nur, was danach kommt
    const stale = Object.keys(state.series).filter((id) => !series.some((entry) => String(entry.id) === id));
    for (const id of stale) delete state.series[id];
    if (stale.length) await saveState(state);

    if (deps.mode === "off" || !client || !session) return;
    let problem: string | null = null;
    for (const entry of series) {
      if (stopped) return;
      try {
        await checkSeries({ client, session }, entry, state, retryNow);
      } catch (e) {
        // Aus Jellyfin entfernte Serien bleiben in Watchabulary, das ist kein Fehler
        if (e instanceof JellyfinError && e.status === 404) continue;
        if (isJellyfinDown(e)) throw e;
        onError(e);
        problem = `${entry.title}: ${messageOf(e)}`;
      }
    }
    if (problem) throw new Error(problem);
  }

  /** Sucht jetzt. Läuft schon eine Suche, kommt keine zweite dazu. `retryNow`: auch wartende Folgen gleich noch einmal */
  function check({ retryNow = false } = {}): Promise<void> {
    if (stopped) return Promise.resolve();
    work ??= run(retryNow)
      .then(() => {
        error = null;
      })
      .catch((e: unknown) => {
        // Ist Jellyfin länger aus, genügt eine Meldung
        if (messageOf(e) !== error) onError(e);
        error = messageOf(e);
      })
      .finally(() => {
        checkedAt = now();
        work = null;
      });
    return work;
  }

  return {
    check,

    /** Sucht ab jetzt regelmäßig */
    start(): void {
      timers.push(setTimeout(() => void check(), FIRST_CHECK_MS), setInterval(() => void check(), CHECK_EVERY_MS));
      for (const timer of timers) timer.unref();
    },

    async status(): Promise<AutoImportStatus> {
      const { series, heldBack } = await readState();
      const { mode } = deps;
      const titles = await listSeries();
      return {
        mode,
        allSeries: deps.selected === null,
        series: titles.map(({ id, title, language }) => ({ id, title, language, enabled: deps.selected?.includes(id) ?? true })),
        running: work !== null,
        checkedAt: checkedAt === null ? null : new Date(checkedAt).toISOString(),
        error: mode === "off" ? null : error,
        waiting: titles.filter(({ id }) => isOn(id)).flatMap(({ id, title }) =>
          Object.values(series[id]?.waiting ?? {}).map(({ season, number, name, reason, next }) => ({
            mediaId: id, title, season, number, name, reason, nextTry: new Date(next).toISOString(),
          })),
        ),
        wordsHeldBack: Object.keys(heldBack).length > 0,
      };
    },

    async close(): Promise<void> {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      await work;
    },
  };
}
