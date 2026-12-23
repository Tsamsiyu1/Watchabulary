import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { createDictionaryService, type DictionaryService } from "../src/dictionary/service.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";

const head = { version: "test", languages: ["eng"], dictDate: "2026-01-01", dictRevisions: [], tags: {} };
const words = {
  ...head,
  words: [
    {
      id: "1",
      kanji: [{ common: true, text: "犬", tags: [] }],
      kana: [{ common: true, text: "いぬ", tags: [], appliesToKanji: ["*"] }],
      sense: [{ partOfSpeech: ["n"], gloss: [{ lang: "eng", text: "dog" }] }],
    },
  ],
};
const names = {
  ...head,
  words: [
    {
      id: "2",
      kanji: [{ text: "目暮", tags: [] }],
      kana: [{ text: "めぐれ", tags: [], appliesToKanji: ["*"] }],
      translation: [{ type: ["surname"], translation: [{ lang: "eng", text: "Megure" }] }],
    },
  ],
};

const kanji = {
  characters: [
    {
      literal: "犬",
      misc: { grade: 1, strokeCounts: [4], frequency: 1326 },
      readingMeaning: {
        groups: [{ readings: [{ type: "pinyin", value: "quan3" }, { type: "ja_on", value: "ケン" }, { type: "ja_kun", value: "いぬ" }], meanings: [{ lang: "en", value: "dog" }, { lang: "fr", value: "chien" }] }],
      },
    },
  ],
};

/** TAR mit einer Datei, davor ein Kopfeintrag, wie ihn manche Programme schreiben. */
function tgz(content: object): Buffer {
  const entry = (name: string, type: string, body: Buffer) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(body.length.toString(8).padStart(11, "0"), 124);
    header.write(type, 156);
    return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };
  const json = Buffer.from(JSON.stringify(content));
  return gzipSync(Buffer.concat([entry("pax.json", "x", Buffer.from("a")), entry("dict.json", "0", json), Buffer.alloc(1024)]));
}

const BASE = "https://github.com/scriptin/jmdict-simplified/releases/download/1/";
let damaged = false;
let offline = false;
let withKanji = true;
const fakeFetch = (async (input: string | URL | Request) => {
  if (offline) throw new TypeError("fetch failed");
  const url = String(input);
  const files = { "jmdict-all-1.json.tgz": tgz(words), "jmnedict-all-1.json.tgz": tgz(names), ...(withKanji ? { "kanjidic2-all-1.json.tgz": tgz(kanji) } : {}) };
  if (url.startsWith("https://api.github.com/")) {
    const assets = Object.entries(files).map(([name, data]) => ({
      name,
      size: data.length,
      digest: `sha256:${createHash("sha256").update(damaged ? "anders" : data).digest("hex")}`,
      browser_download_url: BASE + name,
    }));
    return Response.json({ tag_name: "1", assets });
  }
  return new Response(new Uint8Array(files[url.replace(BASE, "") as keyof typeof files]!));
}) as typeof fetch;

let tokenizer: Tokenizer;
let db: Db;
let dir: string;
let service: DictionaryService;
let unitId: number;

const create = () =>
  createDictionaryService({
    db,
    jmdict: { dbPath: join(dir, "db"), jsonPath: join(dir, "jmdict-all.json") },
    jmnedict: { dbPath: join(dir, "names"), jsonPath: join(dir, "jmnedict-all.json") },
    kanjidic: { dataPath: join(dir, "kanjidic.json"), jsonPath: join(dir, "kanjidic2-all.json") },
    kanjidicMinEntries: 1,
    languages: ["eng"],
    fetch: fakeFetch,
  });
const status = (installed: boolean, withoutMeaning: number) => ({
  languages: { ja: { installed, words: { total: 2, withoutMeaning } }, en: { installed: false, words: { total: 0, withoutMeaning: 0 } } },
  running: null,
  error: null,
});
const word = async (text: string) => (await getEpisodeVocabulary(db, unitId, { mode: "lemma" })).find((item) => item.text === text);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  damaged = false;
  offline = false;
  withKanji = true;
  dir = mkdtempSync(join(tmpdir(), "dictionary-"));
  db = await createTestDb();
  const result = await importSubtitles(db, tokenizer, null, {
    content: "1\n00:00:01,000 --> 00:00:02,000\n目暮と犬。\n",
    media: { title: "Test", type: "movie" },
    unit: { type: "movie" },
  });
  unitId = result.mediaUnitId;
  service = create();
});
afterEach(async () => {
  await service.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Wörterbuch des Servers", () => {
  it("lädt das Wörterbuch und trägt fehlende Bedeutungen nach", async () => {
    await service.start();
    expect(await service.status()).toEqual(status(false, 2));

    expect(service.install("ja")).toBe(true);
    expect(service.install("ja")).toBe(false);
    expect((await service.status()).running).not.toBeNull();
    await service.idle();

    expect(await service.status()).toEqual(status(true, 0));
    expect((await word("犬"))?.meanings).toEqual(["dog"]);
    expect((await word("目暮"))?.meanings).toEqual(["Megure (surname)"]);
    expect(await service.current?.lookup("犬", "NOUN")).toMatchObject({ jmdictId: "1" });

    // Ein Update über ein geöffnetes Wörterbuch hinweg
    service.install("ja");
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: true } }, error: null });
    expect(existsSync(join(dir, "db.building"))).toBe(false);
  });

  it("öffnet ein installiertes Wörterbuch beim nächsten Start", async () => {
    service.install("ja");
    await service.idle();
    await service.close();
    service = create();
    await service.start();
    expect((await service.status()).languages.ja.installed).toBe(true);
    await service.idle();
  });

  it("lädt es bei der Wahl der Lernsprache nur, wenn es fehlt", async () => {
    const auth = testAuth({ db });
    const app = await buildApp({ db, tokenizer, dictionaryService: service, auth, get dictionary() { return service.current; } });
    const signUp = (username: string) =>
      app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } });

    const choose = (cookie: string) =>
      app.inject({ method: "PUT", url: "/api/settings", headers: { cookie }, payload: { nativeLanguage: "de", learningLanguage: "ja" } });

    const cookie = cookieOf(await signUp("marcel"));
    const state = async () => (await app.inject({ url: "/api/features", headers: { cookie } })).json().dictionary;
    expect(service.busy).toBe(false);
    await choose(cookie);
    expect(service.busy).toBe(true);
    await service.idle();
    expect(await state()).toBe("ready");

    // Wer danach dieselbe Sprache wählt, löst nichts mehr aus
    await choose(cookieOf(await signUp("anna")));
    expect(service.busy).toBe(false);
    await app.close();
  });

  it("meldet ohne Internet einen Fehler und lässt sich nachholen", async () => {
    offline = true;
    service.installIfMissing("ja");
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: false } }, running: null, error: expect.stringContaining("reach GitHub") });
    offline = false;
    expect(service.install("ja")).toBe(true);
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: true } }, error: null });
    service.installIfMissing("ja");
    expect(service.busy).toBe(false);
  });

  it("lehnt einen beschädigten Download ab", async () => {
    damaged = true;
    service.install("ja");
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: false } }, running: null, error: expect.stringContaining("damaged") });
    expect(existsSync(join(dir, "db"))).toBe(false);
  });

  it("lädt die Kanji-Daten mit und holt sie nach, wenn das Wörterbuch älter ist", async () => {
    withKanji = false;
    service.install("ja");
    await service.idle();
    // Ohne Kanji-Daten geht das Wörterbuch trotzdem
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: true, words: { withoutMeaning: 0 } } }, error: expect.stringContaining("kanji") });
    expect(service.kanjidic).toBeNull();
    await service.close();

    offline = true;
    service = create();
    await service.start();
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: true } }, error: null });
    await service.close();

    offline = false;
    withKanji = true;
    service = create();
    await service.start();
    await service.idle();
    expect(service.kanjidic?.get("犬")).toEqual({ on: ["ケン"], kun: ["いぬ"], meanings: { de: [], en: ["dog"] }, strokeCount: 4, grade: 1, frequency: 1326 });
    await service.close();

    // Danach liegen sie auf der Platte
    offline = true;
    service = create();
    await service.start();
    await service.idle();
    expect(service.kanjidic?.has("犬")).toBe(true);
  });

  it("nutzt eine von Hand abgelegte Datei", async () => {
    writeFileSync(join(dir, "jmdict-all.json"), JSON.stringify(words));
    await service.start();
    await service.idle();
    expect(await service.status()).toMatchObject({ languages: { ja: { installed: true, words: { withoutMeaning: 1 } } } });
  });
});
