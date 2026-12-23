import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createDictionaryService, type DictionaryService } from "../src/dictionary/service.js";
import { WIKDICT_URL } from "../src/dictionary/wikdict.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import type { DeeplClient } from "../src/translation/deepl.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";
import { wikdictFile } from "./helpers/wikdict.js";

const japanese: Dictionary = {
  lookup: async (baseForm) => ({
    jmdictId: baseForm,
    reading: null,
    meanings: [{ language: "eng", text: `${baseForm} (en)` }, ...(baseForm === "犬" ? [{ language: "ger", text: "Hund" }] : [])],
  }),
};
const translations: { text: string; from: string; to: string }[] = [];
const deepl: DeeplClient = {
  translate: async (text, _context, { from, to }) => {
    translations.push({ text, from, to });
    return `${to}(${text})`;
  },
  translateMany: async (texts, languages) => await Promise.all(texts.map((text) => deepl.translate(text, "", languages))),
  usage: async () => ({ plan: "free" as const, used: 0, limit: 1, key: null, left: 1, periodEnd: null }),
};

let tokenizer: Tokenizer;
let db: Db;
let dir: string;
let service: DictionaryService;
let app: FastifyInstance;
let admin: string;

type Method = "GET" | "POST" | "PUT" | "PATCH";
const call = (method: Method, url: string, payload?: object, cookie = admin) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const get = async (url: string, cookie = admin) => (await call("GET", url, undefined, cookie)).json();
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", { username, password: "geheim123" }, ""));
const choose = (nativeLanguage: string, learningLanguage: string | null, cookie = admin) =>
  call("PUT", "/api/settings", { nativeLanguage, learningLanguage }, cookie);

function upload(url: string, text: string, fields: Record<string, string>, method: "POST" | "PUT" = "POST") {
  const boundary = "----test";
  const parts = Object.entries(fields).map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const payload = `${parts.join("")}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.srt"\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--${boundary}--\r\n`;
  return app.inject({ method, url, headers: { origin: ORIGIN, cookie: admin, "content-type": `multipart/form-data; boundary=${boundary}` }, payload });
}
const srt = (text: string) => `1\n00:00:01,000 --> 00:00:03,000\n${text}\n`;
const importEnglish = (text = "The dog was running\nquickly.") => upload("/api/import", srt(text), { title: "Test", type: "anime", episode: "1", language: "en" });
const importJapanese = () => upload("/api/import", srt("犬が水を飲む。"), { title: "Test", type: "anime", episode: "1", language: "ja" });

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  translations.length = 0;
  dir = mkdtempSync(join(tmpdir(), "languages-"));
  wikdictFile(join(dir, "download.sqlite3"));
  db = await createTestDb();
  const none = { dbPath: join(dir, "none"), jsonPath: join(dir, "none.json") };
  service = createDictionaryService({
    db,
    jmdict: none,
    jmnedict: none,
    wikdictPath: join(dir, "wikdict", "en-de.sqlite3"),
    wikdictMinEntries: 1,
    languages: ["eng", "ger"],
    fetch: (async (url: string) => {
      expect(url).toBe(WIKDICT_URL);
      return new Response(new Uint8Array(readFileSync(join(dir, "download.sqlite3"))));
    }) as unknown as typeof fetch,
  });
  app = await buildApp({
    db,
    tokenizer,
    dictionary: japanese,
    get englishDictionary() {
      return service.english;
    },
    dictionaryService: service,
    deepl,
    auth: testAuth({ db }),
    settings: await createServerSettings(db),
  });
  admin = await signUp("marcel");
});
afterEach(async () => {
  await service.idle();
  await app.close();
  await service.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Sprachen wählen", () => {
  it("ist am Anfang offen und prüft die Auswahl", async () => {
    expect(await get("/api/settings")).toMatchObject({ nativeLanguage: null, learningLanguage: null });
    expect((await choose("en", "en")).statusCode).toBe(400);
    expect((await choose("de", "xx")).statusCode).toBe(400);
    expect((await choose("fr", "ja")).statusCode).toBe(400);
    expect(await get("/api/settings")).toMatchObject({ nativeLanguage: null, learningLanguage: null });
    expect((await choose("de", "en")).json()).toMatchObject({ nativeLanguage: "de", learningLanguage: "en" });
    // Andere Einstellungen ändern daran nichts
    await call("PUT", "/api/settings", { newCardsPerDay: 5 });
    expect(await get("/api/settings")).toMatchObject({ nativeLanguage: "de", learningLanguage: "en", newCardsPerDay: 5 });
  });

  it("lädt das englische Wörterbuch, sobald jemand Englisch lernt", async () => {
    await importEnglish();
    await choose("de", "en");
    await service.idle();
    expect(await get("/api/features")).toMatchObject({ dictionary: "ready" });
    expect(await get("/api/admin/dictionary")).toMatchObject({ running: null, error: null, languages: { en: { installed: true, words: { total: 3, withoutMeaning: 0 } } } });
  });
});

describe("Aktive Sprachen", () => {
  const activate = (...activeLanguages: string[]) => call("PUT", "/api/admin/settings", { activeLanguages });

  it("bietet nur Sprachen an, in denen es Wörter gibt", async () => {
    expect(await get("/api/settings")).toMatchObject({ activeLanguages: ["ja", "en"], availableLanguages: [] });
    // Neuer Server: Der Admin wählt nur seine eigene Sprache und importiert dann etwas
    expect((await choose("de", null)).json()).toMatchObject({ nativeLanguage: "de", learningLanguage: null });
    expect(await get("/api/features")).toMatchObject({ dictionary: "ready" });
    expect((await importEnglish()).statusCode).toBe(201);
    expect(await get("/api/settings")).toMatchObject({ learningLanguage: null, availableLanguages: ["en"] });
    expect(await get("/api/media")).toEqual([]);
    await importJapanese();
    expect((await get("/api/settings")).availableLanguages).toEqual(["ja", "en"]);
    // Der Import hat das Wörterbuch schon geladen
    await service.idle();
    await choose("de", "en");
    expect(await get("/api/features")).toMatchObject({ dictionary: "ready" });
    expect(await get("/api/media")).toHaveLength(1);
  });

  it("zählt auch Wörter aus eigenen Listen, aber nicht aus fremden", async () => {
    await choose("de", "en");
    await service.idle();
    const list = (await call("POST", "/api/lists", { name: "Tiere" })).json().id;
    expect((await get("/api/settings")).availableLanguages).toEqual([]);
    await call("POST", `/api/lists/${list}/words`, { word: "dogs" });
    expect((await get("/api/settings")).availableLanguages).toEqual(["en"]);
    expect((await get("/api/settings", await signUp("anna"))).availableLanguages).toEqual([]);
  });

  it("blendet eine abgeschaltete Sprache aus und behält den Lernstand", async () => {
    await choose("de", "en");
    await service.idle();
    const unit = (await importEnglish()).json().mediaUnitId;
    await importJapanese();
    await call("PUT", `/api/media-units/${unit}/study`);
    expect((await get("/api/review/counts")).new).toBe(3);

    expect((await activate("ja")).json()).toMatchObject({ activeLanguages: ["ja"] });
    expect(await get("/api/settings")).toMatchObject({ nativeLanguage: "de", learningLanguage: null, activeLanguages: ["ja"], availableLanguages: ["ja"] });
    expect(await get("/api/media")).toEqual([]);
    expect((await get("/api/review/next")).card).toBeNull();
    const refused = await choose("de", "en");
    expect([refused.statusCode, refused.json().error]).toEqual([400, "English is not active on this server"]);
    expect((await get("/api/admin/media"))).toHaveLength(2);

    await activate("en", "ja", "en");
    expect((await get("/api/settings")).activeLanguages).toEqual(["ja", "en"]);
    await choose("de", "en");
    expect((await get("/api/review/counts")).new).toBe(3);
  });

  it("lässt mindestens eine Sprache aktiv, und nur Admins ändern das", async () => {
    expect((await activate()).json().error).toBe("At least one language must stay active");
    expect((await activate("xx")).statusCode).toBe(400);
    expect((await call("PUT", "/api/admin/settings", { activeLanguages: ["ja"] }, await signUp("anna"))).statusCode).toBe(403);
    expect((await get("/api/settings")).activeLanguages).toEqual(["ja", "en"]);
  });
});

describe("Medien und Wörter je Sprache", () => {
  let ids: { en: number; ja: number };
  beforeEach(async () => {
    await choose("de", "en");
    await service.idle();
    const [en, ja] = [await importEnglish(), await importJapanese()];
    expect([en.statusCode, ja.statusCode]).toEqual([201, 201]);
    ids = { en: en.json().mediaUnitId, ja: ja.json().mediaUnitId };
  });

  it("zeigt nur Medien in der Lernsprache, auch bei gleichem Titel", async () => {
    expect((await get("/api/media")).map((m: { language: string }) => m.language)).toEqual(["en"]);
    expect((await call("GET", `/api/media-units/${ids.ja}`)).statusCode).toBe(404);
    await choose("de", "ja");
    expect((await get("/api/media")).map((m: { language: string }) => m.language)).toEqual(["ja"]);
    expect((await call("GET", `/api/media-units/${ids.en}`)).statusCode).toBe(404);
    // Die Verwaltung zeigt alles, aber nur Admins
    expect((await get("/api/admin/media")).map((m: { language: string }) => m.language).sort()).toEqual(["en", "ja"]);
    expect((await call("GET", "/api/admin/media", undefined, await signUp("second"))).statusCode).toBe(403);
  });

  it("zeigt Bedeutungen in der eigenen Sprache und sonst auf Englisch", async () => {
    const vocabulary = async (id: number, cookie = admin) =>
      Object.fromEntries((await get(`/api/media-units/${id}/vocabulary?mode=form`, cookie)).items.map((i: { text: string; meanings: string[] }) => [i.text, i.meanings]));
    expect(await vocabulary(ids.en)).toEqual({ dog: ["Hund"], running: ["laufen", "rennen", "betreiben"], quickly: ["schnell"] });
    await choose("de", "ja");
    expect(await vocabulary(ids.ja)).toEqual({ 犬: ["Hund"], 水: ["水 (en)"], 飲む: ["飲む (en)"] });
    const anna = await signUp("anna");
    await choose("en", "ja", anna);
    expect(await vocabulary(ids.ja, anna)).toMatchObject({ 犬: ["犬 (en)"] });
  });

  it("trennt Trainer, Fortschritt und Listen, ohne etwas zu verlieren", async () => {
    await call("PUT", `/api/media-units/${ids.en}/study`);
    const { card, counts } = await get("/api/review/next");
    expect(counts.new).toBe(3);
    expect(card).toMatchObject({ meanings: expect.any(Array), examples: [{ furigana: [] }] });
    await call("POST", `/api/review/${card.progressId}`, { rating: "good" });
    const list = (await call("POST", "/api/lists", { name: "Verben" })).json().id;
    expect((await call("POST", `/api/lists/${list}/words`, { word: "ran" })).json()).toMatchObject({ added: 1 });
    expect((await get(`/api/lists/${list}`)).items).toMatchObject([{ baseForm: "run", meanings: ["laufen", "rennen", "betreiben"] }]);

    await choose("de", "ja");
    expect((await get("/api/review/next")).card).toBeNull();
    expect(await get("/api/lists")).toEqual([]);
    expect((await get("/api/progress")).words).toEqual({ known: 0, started: 0 });

    await choose("de", "en");
    expect(await get("/api/lists")).toHaveLength(1);
    expect((await get("/api/review/counts")).new).toBe(2);
  });

  it("ordnet englischen Wörtern CEFR-Stufen zu", async () => {
    const levels = await get("/api/jlpt");
    expect(levels.map((l: { level: number }) => l.level)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(levels[0].inMedia).toBeGreaterThan(0);
    expect((await get("/api/jlpt/6/vocabulary")).items.map((i: { baseForm: string }) => i.baseForm)).toContain("dog");
    await choose("de", "ja");
    expect((await get("/api/jlpt")).map((l: { level: number }) => l.level)).toEqual([5, 4, 3, 2, 1]);
    const stats = await get("/api/admin/stats");
    expect(stats.cefr[0]).toMatchObject({ level: 6, inMedia: levels[0].inMedia });
    expect(stats.jlpt).toHaveLength(5);
  });

  it("übersetzt Sätze in die eigene Sprache", async () => {
    await call("PUT", `/api/media-units/${ids.en}/study`);
    const [example] = (await get("/api/review/next")).card.examples;
    const url = `/api/subtitles/${example.subtitleId}/translation?start=${example.positionStart}&end=${example.positionEnd}`;
    expect(await get(url)).toMatchObject({ sentence: "de(The dog was running quickly.)" });
    expect(translations.every(({ from, to }) => from === "en" && to === "de")).toBe(true);
    const count = translations.length;
    await get(url);
    expect(translations).toHaveLength(count);
  });

  it("verwaltet Wörter je Sprache und ändert nur die Bedeutung in der eigenen", async () => {
    const words = async (query = "") => (await get(`/api/admin/words?filter=all${query}`)).words as { id: number; baseForm: string; meanings: string[] }[];
    expect((await words()).map((w) => w.baseForm).sort()).toEqual(["dog", "quickly", "run"]);
    const inu = (await words("&language=ja")).find((w) => w.baseForm === "犬")!;
    expect(inu.meanings).toEqual(["Hund"]);
    await call("PUT", `/api/admin/words/${inu.id}`, { reading: "いぬ", meanings: ["der Hund"] });
    expect((await words("&language=ja")).find((w) => w.id === inu.id)!.meanings).toEqual(["der Hund"]);
    await choose("en", "ja");
    expect((await words("&language=ja")).find((w) => w.id === inu.id)!.meanings).toEqual(["犬 (en)"]);
    // Auch wer selbst Englisch spricht, sieht und ändert bei englischen Wörtern die Übersetzung
    const dog = (await words("&language=en")).find((w) => w.baseForm === "dog")!;
    expect(dog.meanings).toEqual(["Hund"]);
    await call("PUT", `/api/admin/words/${dog.id}`, { reading: null, meanings: ["Köter"] });
    await choose("de", "en");
    expect((await words()).find((w) => w.id === dog.id)!.meanings).toEqual(["Köter"]);
    expect(await get("/api/admin/words/lookup?word=run&pos=NOUN")).toEqual({ reading: null, meanings: ["Lauf"] });
  });

  it("nimmt nur Untertitel in der Sprache an", async () => {
    const german = "Ich weiß nicht, was du von mir willst. Er hat das Haus gestern Abend verlassen und ist nicht zurückgekommen. Wo warst du denn?";
    const wrong = await importEnglish(german);
    expect([wrong.statusCode, wrong.json().error]).toEqual([422, "These subtitles contain no English text"]);
    expect((await upload(`/api/media-units/${ids.en}/subtitles`, srt("犬が走る。"), {}, "PUT")).statusCode).toBe(422);
    // Die Sprache der Folge zählt, nicht die Lernsprache
    await choose("de", "ja");
    expect((await upload(`/api/media-units/${ids.en}/subtitles`, srt("Run, dog!"), {}, "PUT")).statusCode).toBe(200);
  });

  it("gibt Listen mit Sprache weiter", async () => {
    const list = (await call("POST", "/api/lists", { name: "Tiere" })).json().id;
    await call("POST", `/api/lists/${list}/words`, { word: "dogs" });
    const file = await get(`/api/lists/${list}/export`);
    expect(file).toMatchObject({ version: 2, language: "en", words: [{ word: "dog", meanings: ["Hund"] }] });
    expect((await call("POST", "/api/lists/import", file)).statusCode).toBe(200);
    await choose("de", "ja");
    const refused = await call("POST", "/api/lists/import", file);
    expect([refused.statusCode, refused.json().error]).toEqual([400, expect.stringContaining("learning English")]);
  });

  it("exportiert für Anki nur die Lernsprache, mit eigenem Stapel", async () => {
    await call("PUT", `/api/media-units/${ids.en}/study`);
    expect((await call("GET", "/api/export/anki")).statusCode).toBe(200);
    await choose("de", "ja");
    expect((await call("GET", "/api/export/anki")).statusCode).toBe(404);
  });

  it("stellt ein Backup mit beiden Sprachen wieder her", async () => {
    await call("PUT", `/api/media-units/${ids.en}/study`);
    await choose("de", "ja");
    await call("PUT", `/api/media-units/${ids.ja}/study`);
    const { createBackup } = await import("../src/backup/create.js");
    const { restoreBackup } = await import("../src/backup/restore.js");
    const backup = await createBackup(db, 1);
    expect(backup).toMatchObject({ version: 2, settings: { nativeLanguage: "de", learningLanguage: "ja" } });
    expect(new Set(backup.words.map((word) => word.language))).toEqual(new Set(["en", "ja"]));
    const { EnglishTokenizer } = await import("../src/lib/english/tokenize.js");
    const toolsFor = async (language: string) => ({ tokenizer: language === "en" ? await EnglishTokenizer.create() : tokenizer, dictionary: null });
    const result = await restoreBackup(db, 1, backup, { toolsFor, replace: true, trusted: false });
    expect(result).toMatchObject({ restored: 6, skipped: 0, missingMedia: [] });
    // Eine abgeschaltete Lernsprache kommt auch über ein Backup nicht zurück
    await call("PUT", "/api/admin/settings", { activeLanguages: ["en"] });
    await restoreBackup(db, 1, backup, { toolsFor, replace: true, trusted: false, activeLanguages: ["en"] });
    expect((await get("/api/settings")).learningLanguage).toBeNull();
  });
});

it("die Wörterbuchdatei wird geprüft", async () => {
  const broken = new Database(join(dir, "broken.sqlite3"));
  broken.exec("CREATE TABLE simple_translation (written_rep TEXT)");
  broken.close();
  const { downloadWikdict } = await import("../src/dictionary/wikdict.js");
  const fake = (async () => new Response(new Uint8Array(readFileSync(join(dir, "broken.sqlite3"))))) as unknown as typeof fetch;
  await expect(downloadWikdict(fake, join(dir, "x.sqlite3"))).rejects.toThrow(/damaged/);
});
