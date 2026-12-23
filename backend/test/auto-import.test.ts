import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { media, mediaUnits } from "../src/db/schema.js";
import { createAutoImport, type AutoImport, type AutoImportMode } from "../src/import/auto-import.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { JellyfinError, type JellyfinClient, type JellyfinItem, type RemoteSubtitle } from "../src/jellyfin/client.js";
import type { LearningLanguage } from "../src/languages.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { deleteMediaUnit, listMedia, setJellyfinArtwork } from "../src/media/media.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import type { SubtitleProvider, SubtitleQuery } from "../src/subtitle-providers/provider.js";
import type { DeeplClient, DeeplUsage } from "../src/translation/deepl.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";
import { createFakeJellyfin, SERIES_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

const HOUR = 3_600_000;
const srt = (text: string) => `1\n00:00:01,000 --> 00:00:03,000\n${text}\n`;
const idOf = (season: number, number: number) => `${season}${String(number).padStart(3, "0")}`.padStart(32, "0");

describe("Neue Folgen aus Jellyfin", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let auto: AutoImport;
  let jellyfin: JellyfinClient;
  let episodes: JellyfinItem[];
  /** Untertitel je Folge, ohne Eintrag hat sie keine */
  let subtitles: Record<string, string>;
  let mode: AutoImportMode;
  let selected: number[] | null;
  let providers: SubtitleProvider[];
  let time: number;
  let usage: Partial<DeeplUsage> | null;
  let hasDeepl: boolean;
  /** Was zu DeepL ging: Sprache und ID, ab der die Wörter neu sind */
  let translated: [LearningLanguage, number][];
  let errors: unknown[];
  let seriesError: JellyfinError | null;

  const episode = (season: number, number: number, extra: Partial<JellyfinItem> = {}): JellyfinItem => ({
    id: idOf(season, number), name: `Folge ${number}`, type: "Episode", year: null, seriesName: "Conan in Jellyfin", season, episode: number, hasImage: false,
    seriesId: SERIES_ID, seasonId: null, imdbId: null, tmdbId: null, anilistId: null, originalTitle: null, officialRating: null, ...extra,
  });
  /** Neue Folge in Jellyfin, mit japanischen Untertiteln */
  const add = (season: number, number: number, text = "犬が走りました。") => {
    episodes.push(episode(season, number));
    subtitles[idOf(season, number)] = text;
  };
  const imported = async () => (await listMedia(db)).flatMap((entry) => entry.units.map((unit) => `${entry.title} ${unit.season}x${unit.number}`));
  const waiting = async () => (await auto.status()).waiting;

  const create = () =>
    createAutoImport({
      db,
      importWith: async (_language, action, onNewWords) => {
        const result = await action({ tokenizer, dictionary: null });
        await onNewWords?.(7);
        return result;
      },
      words: { processNew: async (language, after) => void translated.push([language, after]), idle: async () => {} },
      get mode() {
        return mode;
      },
      get selected() {
        return selected;
      },
      activeLanguages: ["ja", "en"],
      get jellyfin() {
        return jellyfin;
      },
      jellyfinSession: SHARED_SESSION,
      get subtitleProviders() {
        return providers;
      },
      get deepl() {
        if (!hasDeepl) return null;
        return { usage: async () => (usage ? { left: null, limit: null, key: null, ...usage } : Promise.reject(new Error("weg"))) } as unknown as DeeplClient;
      },
      onError: (error) => errors.push(error),
      now: () => time,
    });

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  beforeEach(async () => {
    db = await createTestDb();
    episodes = [];
    subtitles = {};
    mode = "tracks";
    selected = null;
    providers = [];
    time = Date.UTC(2027, 0, 1);
    usage = {};
    hasDeepl = false;
    translated = [];
    errors = [];
    seriesError = null;
    jellyfin = {
      ...createFakeJellyfin().client,
      episodes: async () => {
        if (seriesError) throw seriesError;
        return episodes;
      },
      mediaSources: async (_session, id) => [
        {
          id,
          name: "",
          audioIndex: null,
          subtitles: id in subtitles ? [{ index: 2, language: "jpn", title: "", codec: "subrip", external: false, isDefault: true, textBased: true, inLanguage: true }] : [],
        },
      ],
      subtitle: async (_session, id) => srt(subtitles[id]),
      searchSubtitles: async () => [],
    };
    // Folge 1 ist importiert, Folge 2 gibt es nur in Jellyfin
    add(1, 1);
    add(1, 2);
    const first = await importSubtitles(db, tokenizer, null, { content: srt("猫が好き。"), media: { title: "Conan", type: "anime" }, unit: { type: "episode", season: 1, number: 1 } });
    await setJellyfinArtwork(db, first.mediaUnitId, { mediaItemId: SERIES_ID, seasonId: null });
    auto = create();
  });
  afterEach(() => auto.close());

  it("importiert nur, was nach der ersten Suche dazukommt, in dieselbe Serie", async () => {
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1"]);

    add(1, 3);
    // Ein Neustart ändert nichts
    auto = create();
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1", "Conan 1x3"]);
    const unit = await db.select().from(mediaUnits).where(eq(mediaUnits.number, 3)).get();
    expect(unit).toMatchObject({ title: "Folge 3", jellyfinItemId: idOf(1, 3), jellyfinMediaSourceId: idOf(1, 3) });
    expect(errors).toEqual([]);
  });

  it("holt Gelöschtes nicht zurück und verwechselt ersetzte Dateien nicht mit neuen Folgen", async () => {
    await auto.check();
    add(1, 3);
    await auto.check();
    const unit = (await db.select().from(mediaUnits).where(eq(mediaUnits.number, 3)).get())!;
    await deleteMediaUnit(db, unit.id);
    // Folge 2 bekommt eine bessere Datei und damit eine neue ID
    episodes[1] = episode(1, 2, { id: "f".repeat(32) });
    subtitles["f".repeat(32)] = "犬";
    // Folge 3 bekommt eine andere Nummer
    episodes[2] = episode(2, 1, { id: idOf(1, 3) });
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1"]);
  });

  it("wartet bei Folgen ohne Nummer und legt eine gelöschte Serie nicht wieder an", async () => {
    await auto.check();
    episodes.push(episode(1, 3, { episode: null }));
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1"]);

    episodes.pop();
    add(1, 3);
    const original = jellyfin.subtitle;
    jellyfin.subtitle = async (...args) => {
      await db.delete(media).run();
      return original(...args);
    };
    await auto.check();
    expect(await listMedia(db)).toEqual([]);
  });

  it("versucht es ohne Untertitel später wieder, immer seltener und nicht ewig", async () => {
    await auto.check();
    episodes.push(episode(1, 3));
    await auto.check();
    expect(await waiting()).toMatchObject([{ title: "Conan", season: 1, number: 3, reason: "No Japanese text subtitles", nextTry: new Date(time + HOUR).toISOString() }]);

    time += HOUR;
    await auto.check();
    expect((await waiting())[0].nextTry).toBe(new Date(time + 2 * HOUR).toISOString());

    subtitles[idOf(1, 3)] = "犬が走りました。";
    time += HOUR;
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1"]);
    // Auf Wunsch sofort
    await auto.check({ retryNow: true });
    expect(await imported()).toEqual(["Conan 1x1", "Conan 1x3"]);
    expect(await waiting()).toEqual([]);

    episodes.push(episode(1, 4));
    await auto.check();
    time += 31 * 24 * HOUR;
    await auto.check();
    expect(await waiting()).toEqual([]);
    subtitles[idOf(1, 4)] = "犬";
    await auto.check({ retryNow: true });
    expect(await imported()).toHaveLength(2);
  });

  it("importiert abgeschaltet nichts, auch nicht nachträglich", async () => {
    await auto.check();
    mode = "off";
    add(1, 3);
    await auto.check();
    mode = "tracks";
    await auto.check();
    add(1, 4);
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1", "Conan 1x4"]);
  });

  it("importiert nur für angehakte Serien, ab dem Anhaken", async () => {
    const other = await importSubtitles(db, tokenizer, null, { content: srt("猫が好き。"), media: { title: "Andere", type: "anime" }, unit: { type: "episode", season: 1, number: 1 } });
    await setJellyfinArtwork(db, other.mediaUnitId, { mediaItemId: "e".repeat(32), seasonId: null });
    const conan = (await db.select().from(media).where(eq(media.title, "Conan")).get())!.id;
    selected = [conan];
    await auto.check();
    add(1, 3);
    await auto.check();
    expect((await imported()).sort()).toEqual(["Andere 1x1", "Conan 1x1", "Conan 1x3"]);
    expect(await auto.status()).toMatchObject({ allSeries: false, series: [{ title: "Conan", enabled: true }, { title: "Andere", enabled: false }] });

    selected = [conan, other.mediaId];
    await auto.check();
    expect(await imported()).toHaveLength(3);
    add(1, 4);
    await auto.check();
    expect((await imported()).sort()).toEqual(["Andere 1x1", "Andere 1x4", "Conan 1x1", "Conan 1x3", "Conan 1x4"]);
  });

  it("lässt sich von einer kaputten Folge nicht aufhalten und meldet einen Ausfall einmal", async () => {
    await auto.check();
    add(1, 3);
    add(1, 4);
    const original = jellyfin.subtitle;
    jellyfin.subtitle = async (session, id, ...rest) => {
      if (id === idOf(1, 3)) throw new JellyfinError("Jellyfin is unreachable: timeout");
      return original(session, id, ...rest);
    };
    await auto.check();
    expect(await imported()).toEqual(["Conan 1x1", "Conan 1x4"]);
    expect(await waiting()).toMatchObject([{ number: 3, reason: "Jellyfin is unreachable: timeout" }]);

    errors = [];
    seriesError = new JellyfinError("Jellyfin is unreachable: weg");
    await auto.check();
    await auto.check();
    expect(errors).toHaveLength(1);
    expect((await auto.status()).error).toBe("Jellyfin is unreachable: weg");
    // In Jellyfin gelöscht ist kein Fehler
    seriesError = new JellyfinError("Jellyfin responded with 404", 404);
    await auto.check();
    expect((await auto.status()).error).toBeNull();
  });

  describe("im Netz", () => {
    const found = (id: string, extra: Partial<RemoteSubtitle> = {}): RemoteSubtitle => ({
      id, name: id, title: "Conan", provider: "", downloads: null, hashMatch: false, hearingImpaired: false, forced: false, machineTranslated: false, ...extra,
    });
    let queries: SubtitleQuery[];
    let loaded: string[];
    const provider = (name: string, results: RemoteSubtitle[]): SubtitleProvider => ({
      name,
      languages: ["ja"],
      owns: () => true,
      search: async (query) => (queries.push(query), results),
      download: async (id) => (loaded.push(id), srt(id.startsWith("en") ? "The dog ran." : "犬が走りました。")),
      verify: async () => {},
    });
    beforeEach(async () => {
      queries = [];
      loaded = [];
      await auto.check();
    });

    it("sucht nur, wenn es eingeschaltet ist, und nur über eindeutige IDs", async () => {
      providers = [provider("OpenSubtitles", [found("ki", { machineTranslated: true }), found("teil", { forced: true }), found("en"), found("gut")])];
      episodes.push(episode(1, 3));
      await auto.check();
      expect(queries).toEqual([]);

      mode = "online";
      await auto.check({ retryNow: true });
      expect(queries).toMatchObject([{ title: "", originalTitle: null, tmdbId: "30983", season: 1, episode: 3 }]);
      expect(loaded).toEqual(["en", "gut"]);
      expect(await imported()).toEqual(["Conan 1x1", "Conan 1x3"]);
    });

    it("lädt höchstens zwei Dateien je Versuch", async () => {
      mode = "online";
      providers = [provider("OpenSubtitles", [found("en1"), found("en2"), found("gut")])];
      episodes.push(episode(1, 3));
      await auto.check();
      expect(loaded).toEqual(["en1", "en2"]);
      expect(await waiting()).toHaveLength(1);
    });

    it("nimmt von Jimaku nichts, was zu einer anderen Staffel gehören kann", async () => {
      mode = "online";
      providers = [provider("Jimaku", [found("a")])];
      episodes.push(episode(2, 1));
      await auto.check();
      expect(loaded).toEqual([]);

      providers = [provider("Jimaku", [found("a"), found("b", { title: "Conan 2" })])];
      episodes.push(episode(1, 3));
      await auto.check();
      expect(loaded).toEqual([]);

      providers = [provider("Jimaku", [found("a"), found("b")])];
      await auto.check({ retryNow: true });
      expect(await imported()).toEqual(["Conan 1x1", "Conan 1x3"]);
    });
  });

  it("lässt ein Zehntel des DeepL-Kontingents übrig und holt die Wörter später nach", async () => {
    await auto.check();
    hasDeepl = true;
    usage = { left: 60_000, limit: 500_000 };
    add(1, 3);
    await auto.check();
    expect(translated).toEqual([["ja", 7]]);

    usage = { left: 50_000, limit: 500_000 };
    add(1, 4);
    await auto.check();
    usage = null;
    add(1, 5);
    await auto.check();
    expect(await imported()).toHaveLength(4);
    expect(translated).toHaveLength(1);
    expect((await auto.status()).wordsHeldBack).toBe(true);

    // Neuer Monat, auch wenn der Import inzwischen aus ist
    usage = { left: 500_000, limit: 500_000 };
    mode = "off";
    await auto.check();
    expect(translated).toEqual([["ja", 7], ["ja", 7]]);
    expect((await auto.status()).wordsHeldBack).toBe(false);
  });

  it("lässt sich vom Admin einstellen und anstoßen, von anderen nicht", async () => {
    const settings = await createServerSettings(db);
    const app: FastifyInstance = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }), settings, jellyfin, jellyfinSession: SHARED_SESSION });
    const signUp = async (username: string) =>
      cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
    const [admin, user] = [await signUp("marcel"), await signUp("berta")];
    const call = (method: "GET" | "POST" | "PUT", url: string, cookie: string, payload?: object) => app.inject({ method, url, payload, headers: { cookie, origin: ORIGIN } });
    const status = async () => (await call("GET", "/api/admin/auto-import", admin)).json();
    const check = async () => {
      expect((await call("POST", "/api/admin/auto-import/check", admin)).statusCode).toBe(202);
      await expect.poll(async () => (await status()).running).toBe(false);
    };

    expect(await status()).toEqual({ mode: "tracks", allSeries: true, series: [{ id: expect.any(Number), title: "Conan", language: "ja", enabled: true }], running: false, checkedAt: null, error: null, waiting: [], wordsHeldBack: false });
    expect((await call("POST", "/api/admin/auto-import/check", user)).statusCode).toBe(403);
    await check();
    add(1, 3);
    await check();
    expect(await imported()).toEqual(["Conan 1x1", "Conan 1x3"]);

    // Kein Haken ist etwas anderes als alle
    expect((await call("PUT", "/api/admin/settings", admin, { autoImportSeries: [] })).json()).toMatchObject({ autoImportSeries: [] });
    expect(await status()).toMatchObject({ allSeries: false, series: [{ enabled: false }] });
    expect((await call("PUT", "/api/admin/settings", admin, { autoImportSeries: null })).json()).toMatchObject({ autoImportSeries: null });

    expect((await call("PUT", "/api/admin/settings", admin, { autoImport: "immer" })).statusCode).toBe(400);
    expect((await call("PUT", "/api/admin/settings", admin, { autoImport: "off" })).json()).toMatchObject({ autoImport: "off" });
    add(1, 4);
    await check();
    expect(await imported()).toHaveLength(2);
    await app.close();
  });
});
