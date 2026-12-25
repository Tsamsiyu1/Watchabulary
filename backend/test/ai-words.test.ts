import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, mediaUnits, occurrences, serverSettings, subtitles, wordCorrections, wordForms } from "../src/db/schema.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import type { DeeplClient } from "../src/translation/deepl.js";
import { AI_WAIT_MS } from "../src/vocabulary/ai-words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const known: Record<string, Record<string, string>> = { 犬: { eng: "dog", ger: "Spion" }, 猫: { eng: "cat" }, 学校: { ger: "Schule" }, 自転: { ger: "Rotation" } };
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    known[baseForm] ? { jmdictId: baseForm, reading: null, meanings: Object.entries(known[baseForm]).map(([language, text]) => ({ language, text })) } : null,
};

interface Exported {
  id: number;
  word: string;
  meanings: string[];
  english?: string[];
  sentences: { place: number; title: string; text: string }[];
}

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let translated: string[];
let episode: number;
const deepl = {
  translateMany: async (texts: string[]) => {
    translated.push(...texts);
    return texts;
  },
  usage: async () => ({ plan: "free", used: 0, limit: 500_000, key: null, left: 500_000, periodEnd: null }),
} as unknown as DeeplClient;

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = admin) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const open = async () => {
  const settings = await createServerSettings(db);
  app = await buildApp({ db, tokenizer, dictionary, settings, deepl, auth: testAuth({ db }) });
  await app.ready();
};
const add = async (...lines: string[]) => {
  const srt = lines.map((text, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\n${text}\n`).join("\n");
  const fields = { title: "Conan", language: "ja", season: "1", episode: String(++episode) };
  const parts = Object.entries(fields).map(([name, value]) => `--x\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const response = await app.inject({
    method: "POST",
    url: "/api/import",
    headers: { origin: ORIGIN, cookie: admin, "content-type": "multipart/form-data; boundary=x" },
    payload: `${parts.join("")}--x\r\nContent-Disposition: form-data; name="file"; filename="a.srt"\r\nContent-Type: text/plain\r\n\r\n${srt}\r\n--x--\r\n`,
  });
  expect(response.statusCode, response.body).toBe(201);
};
const status = async () => (await call("GET", "/api/admin/words/ai")).json();
const exportFile = async (query = "") => (await call("GET", `/api/admin/words/ai/export?language=ja${query}`)).body;
const exported = async (query = ""): Promise<Exported[]> =>
  (await exportFile(query)).split("# Words\n")[1].trim().split("\n").map((line) => JSON.parse(line));
const word = async (name: string) => (await exported()).find((entry) => entry.word === name)!;
const answer = async (entries: unknown[] | string, apply = true) => {
  const text = typeof entries === "string" ? entries : entries.map((entry) => JSON.stringify(entry)).join("\n");
  const response = await call("POST", "/api/admin/words/ai/import", { answer: text, apply });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const meaningsOf = async (baseForm: string, language = "ger") =>
  (await db.select({ language: lemmaMeanings.language, meaning: lemmaMeanings.meaning }).from(lemmaMeanings).innerJoin(lemmas, eq(lemmas.id, lemmaMeanings.lemmaId)).where(eq(lemmas.baseForm, baseForm)).orderBy(lemmaMeanings.position).all())
    .filter((row) => row.language === language)
    .map((row) => row.meaning);
const textsOf = async (baseForm: string) =>
  (await db.select({ text: subtitles.text, start: occurrences.positionStart, end: occurrences.positionEnd }).from(occurrences).innerJoin(subtitles, eq(subtitles.id, occurrences.subtitleId)).innerJoin(wordForms, eq(wordForms.id, occurrences.formId)).innerJoin(lemmas, eq(lemmas.id, wordForms.lemmaId)).where(eq(lemmas.baseForm, baseForm)).orderBy(occurrences.id).all())
    .map(({ text, start, end }) => `${text}:${text.slice(start, end)}`);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  translated = [];
  episode = 0;
  await open();
  admin = cookieOf(await call("POST", "/api/auth/sign-up/email", { username: "marcel", password: "geheim123" }, ""));
  await call("PUT", "/api/settings", { nativeLanguage: "de" });
  await add("学校だ。");
  await call("PUT", "/api/admin/settings", { aiWords: true });
});
afterEach(() => app.close());

describe("Neue Wörter per KI", () => {
  it("wartet nur mit neuen Wörtern und schickt sie nicht an DeepL", async () => {
    await add("犬と学校。", "鳥だ。");
    expect(await status()).toMatchObject([{ language: "ja", words: 2 }]);
    expect((await exported()).map((entry) => entry.word)).toEqual(["犬", "鳥"]);
    expect(translated.join()).not.toMatch(/犬|鳥/);
    // Ohne Häkchen wie bisher, die wartenden bleiben trotzdem aus
    await call("PUT", "/api/admin/settings", { aiWords: false });
    await add("馬だ。");
    await expect.poll(() => translated.join()).toContain("馬");
    expect(translated.join()).not.toContain("鳥");
    expect(await status()).toMatchObject([{ words: 2 }]);
  });

  it("exportiert Anleitung, Bedeutungen und Sätze mit markiertem Wort, auch in Teilen", async () => {
    await add("犬と猫。", "犬だ。");
    const file = await exportFile();
    expect(file).toContain("The learners speak German");
    expect(file).toContain("for all 2 words");
    const [dog, cat] = await exported();
    expect(dog).toMatchObject({ word: "犬", meanings: ["Spion"], count: 2, sentences: [{ title: "Conan", text: "【犬】と猫。" }, { text: "【犬】だ。" }] });
    expect(cat).toMatchObject({ word: "猫", meanings: [], english: ["cat"] });
    expect((await exported("&offset=1&limit=1")).map((entry) => entry.word)).toEqual(["猫"]);
    expect((await call("GET", "/api/admin/words/ai/export?language=ja&offset=2")).statusCode).toBe(404);
  });

  it("exportiert auf Wunsch nur Wörter aus einer Folge, mit Sätzen von überall", async () => {
    await add("犬と猫。");
    await add("犬と鳥。");
    const [{ units }] = await status();
    expect(units).toHaveLength(2);
    const [first, second] = [...units].sort((a: number, b: number) => a - b);
    const scoped = async (query: string) => (await call("GET", `/api/admin/words/ai?${query}`)).json();
    expect(await scoped(`unit=${second}`)).toMatchObject([{ words: 2, units: [second] }]);
    expect(await scoped("media=1&season=1")).toMatchObject([{ words: 3 }]);
    expect(await scoped("media=1&season=2")).toEqual([]);

    const words = await exported(`&unit=${second}`);
    expect(words.map((entry) => entry.word)).toEqual(["犬", "鳥"]);
    expect(words[0].sentences.map((sentence) => sentence.text)).toEqual(["【犬】と猫。", "【犬】と鳥。"]);
    expect((await exported(`&unit=${second}&offset=1&limit=1`)).map((entry) => entry.word)).toEqual(["鳥"]);
    expect((await exported(`&unit=${first}`)).map((entry) => entry.word)).toEqual(["犬", "猫"]);
    expect((await call("GET", "/api/admin/words/ai/export?language=ja&media=1&season=2")).statusCode).toBe(404);
  });

  it("prüft auf Wunsch auch vorhandene Wörter, ohne Frist und jedes nur einmal", async () => {
    await call("PUT", "/api/admin/settings", { aiWords: false });
    await add("犬と猫。");
    await add("猫と学校。");
    expect(await status()).toEqual([]);
    const choose = async (payload: object) => (await call("POST", "/api/admin/words/ai", { language: "ja", ...payload })).json();
    const units = (await db.select({ id: mediaUnits.id }).from(mediaUnits).orderBy(mediaUnits.id).all()).map((unit) => unit.id);

    expect(await choose({ unit: String(units[1]) })).toEqual({ added: 2, checked: 0, complete: 0 });
    expect(await choose({ unit: String(units[1]) })).toEqual({ added: 0, checked: 0, complete: 0 });
    expect(await status()).toMatchObject([{ words: 2, chosen: 2, until: null }]);
    expect((await exported()).map((entry) => entry.word)).toEqual(["犬", "猫"]);

    const dog = await word("犬");
    await answer([{ id: dog.id, word: "犬", meanings: ["Hund"] }]);
    expect(await meaningsOf("犬")).toEqual(["Hund"]);
    // „学校だ。“ aus der ersten Folge gehört auch zur Serie
    expect(await choose({ media: "1" })).toEqual({ added: 2, checked: 1, complete: 0 });
    expect((await exported()).map((entry) => entry.word)).toEqual(["学校", "だ", "猫"]);

    // Neue Wörter laufen ab, ausgewählte nicht
    await call("PUT", "/api/admin/settings", { aiWords: true });
    await add("鳥だ。");
    expect(await status()).toMatchObject([{ words: 4, chosen: 3, until: expect.any(String) }]);
    expect((await call("DELETE", "/api/admin/words/ai?language=ja")).statusCode).toBe(204);
    expect(await status()).toMatchObject([{ words: 3, chosen: 3, until: null }]);
    await add("魚だ。");
    expect((await call("DELETE", "/api/admin/words/ai?language=ja&chosen=true")).statusCode).toBe(204);
    expect((await exported()).map((entry) => entry.word)).toEqual(["魚"]);

    expect((await call("POST", "/api/admin/words/ai", { language: "ja", media: "999" })).statusCode).toBe(404);
  });

  it("ergänzt auf Wunsch nur fehlende Bedeutungen und lässt alle anderen in Ruhe", async () => {
    await call("PUT", "/api/admin/settings", { aiWords: false });
    await add("犬と猫。", "自転車と馬。");
    // 猫 ist nur auf Englisch bekannt, 馬 gar nicht: Das DeepL im Test liefert keine brauchbare Übersetzung
    await expect.poll(() => translated.join()).toContain("馬");
    const idOf = async (name: string) => (await db.select({ id: lemmas.id }).from(lemmas).where(eq(lemmas.baseForm, name)).get())!.id;
    const choose = async (onlyMissing: boolean) => (await call("POST", "/api/admin/words/ai", { language: "ja", onlyMissing })).json();

    const result = await choose(true);
    expect(result.complete).toBeGreaterThan(0);
    const names = (await exported()).map((entry) => entry.word);
    expect(names).toEqual(expect.arrayContaining(["猫", "馬"]));
    expect(names).not.toContain("犬");
    expect(names).toHaveLength(result.added);

    // Eine Antwort für 犬 ändert nichts, auch nicht über den Umweg einer neuen Zuordnung
    const cat = await word("猫");
    const fix = [{ places: [cat.sentences[0].place], surface: "猫", word: "犬", pos: "NOUN", reading: "ワン", meanings: ["Hund"] }];
    expect(await answer([{ id: await idOf("犬"), word: "犬", meanings: ["Hund"] }], false)).toMatchObject({ changed: 0, skipped: { notNew: 1 } });
    await answer([{ id: cat.id, word: "猫", fix }]);
    expect(await meaningsOf("犬")).toEqual(["Spion"]);

    // Inzwischen von Hand ergänzt: wartet nicht mehr
    const horse = await word("馬");
    await db.insert(lemmaMeanings).values({ lemmaId: horse.id, language: "ger", meaning: "Pferd", position: 0 }).run();
    expect(await answer([{ id: horse.id, word: "馬", meanings: ["Ross"] }])).toMatchObject({ changed: 0, skipped: { notNew: 1 } });
    expect(await meaningsOf("馬")).toEqual(["Pferd"]);

    // Ohne Häkchen darf die KI wieder alles ändern
    await choose(false);
    expect((await exported()).map((entry) => entry.word)).toEqual(expect.arrayContaining(["犬", "馬"]));
    await answer([{ id: horse.id, word: "馬", meanings: ["Ross"] }]);
    expect(await meaningsOf("馬")).toEqual(["Ross"]);
  });

  describe("anderswo geprüfte Wörter", () => {
    const upload = async (content: object | Buffer, apply = true) => {
      const body = Buffer.isBuffer(content) ? content : Buffer.from(JSON.stringify(content));
      const response = await app.inject({
        method: "POST",
        url: `/api/admin/words/import${apply ? "?apply=true" : ""}`,
        headers: { origin: ORIGIN, cookie: admin, "content-type": "multipart/form-data; boundary=x" },
        payload: Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="w.json"\r\n\r\n'), body, Buffer.from("\r\n--x--\r\n")]),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    const noun = (baseForm: string) => ({ baseForm, pos: "NOUN" });
    const corrections = (items: object[], checked?: object[]) => ({ format: "watchabulary-corrections", version: 1, language: "ja", native: "de", corrections: items, checked });
    const waiting = async () => ((await status()).length ? (await exported()).map((entry) => entry.word) : []);

    it("hakt mit einer Korrekturdatei ab, was darin steht", async () => {
      await add("犬と猫と鳥。", "自転だ。");
      expect(await waiting()).toEqual(["犬", "猫", "鳥", "自転"]);
      const file = corrections([{ lemma: noun("犬"), action: "meanings", meanings: ["Hund"], previous: ["Spion"] }, { lemma: noun("鳥"), action: "remove" }]);
      expect(await upload(file, false)).toMatchObject({ applied: false, answered: 2 });
      expect(await waiting()).toHaveLength(4);
      expect(await upload(file)).toMatchObject({ changed: 1, removed: 1, answered: 2 });
      expect(await waiting()).toEqual(["猫", "自転"]);
      expect(await upload(file)).toMatchObject({ unchanged: 2, answered: 0 });

      // 猫 hat noch keine deutsche Bedeutung und wartet deshalb weiter
      expect(await upload(corrections([], [noun("自転"), noun("猫"), noun("馬")]))).toMatchObject({ changed: 0, answered: 1 });
      expect(await waiting()).toEqual(["猫"]);
      expect((await call("POST", "/api/admin/words/ai", { language: "ja" })).json()).toMatchObject({ checked: 2 });
    });

    it("hakt auch ab, was schon vorher mit derselben Datei geändert wurde, aber nicht, was inzwischen anders ist", async () => {
      await add("犬と自転。");
      const { id } = await word("犬");
      await db.update(lemmaMeanings).set({ meaning: "Hund" }).where(eq(lemmaMeanings.lemmaId, id)).run();
      const file = corrections([
        { lemma: noun("犬"), action: "meanings", meanings: ["Hund"], previous: ["Spion"] },
        { lemma: noun("自転"), action: "meanings", meanings: ["Umdrehung"], previous: ["Kreisel"] },
      ]);
      expect(await upload(file)).toMatchObject({ changed: 0, answered: 1, skipped: { changed: 1 } });
      expect(await waiting()).toEqual(["自転"]);
    });

    it("hakt mit einem Export nur ab, was er ändert", async () => {
      await add("犬と自転。");
      const backup = (await call("GET", "/api/admin/words/export")).rawPayload;
      expect(await upload(backup)).toMatchObject({ changed: 0, answered: 0 });
      const { id } = await word("犬");
      await db.update(lemmaMeanings).set({ meaning: "Hund" }).where(eq(lemmaMeanings.lemmaId, id)).run();
      expect(await upload(backup)).toMatchObject({ changed: 1, answered: 1 });
      expect(await waiting()).toEqual(["自転"]);
    });

    it("lässt sich für einen Titel oder eine Folge von Hand abhaken, Unbekanntes geht dann an DeepL", async () => {
      await add("犬と猫。");
      await add("鳥だ。");
      const [{ units }] = await status();
      const last = Math.max(...units);
      expect(translated.join()).not.toContain("鳥");
      expect((await call("POST", "/api/admin/words/ai/checked", { language: "ja", unit: last })).json()).toEqual({ checked: 1 });
      expect(await waiting()).toEqual(["犬", "猫"]);
      await expect.poll(() => translated.join()).toContain("鳥");
      expect((await call("POST", "/api/admin/words/ai/checked", { language: "ja" })).json()).toEqual({ checked: 2 });
      expect(await status()).toEqual([]);
      expect((await call("POST", "/api/admin/words/ai", { language: "ja", media: 1, season: 1 })).json()).toMatchObject({ checked: 3 });
    });
  });

  it("übernimmt nach der Vorschau, was die KI beantwortet hat, der Rest wartet weiter", async () => {
    await add("犬と猫と鳥。");
    const [dog, cat, bird] = await exported();
    const text = `Gern!\n\n\`\`\`jsonl\n${JSON.stringify({ id: dog.id, word: "犬", meanings: ["Hund"], note: "Tier" })}\n${JSON.stringify({ id: cat.id, word: "猫", ok: true })}\n{"id":${bird.id},"word":"鳥","mean\n\`\`\``;
    const preview = await answer(text, false);
    // „ok“ zählt nicht, solange die deutsche Bedeutung fehlt
    expect(preview).toMatchObject({ applied: false, answered: 1, changed: 1, skipped: { invalid: 1 }, changes: [{ baseForm: "犬", meanings: { before: ["Spion"], after: ["Hund"] } }] });
    expect(await meaningsOf("犬")).toEqual(["Spion"]);
    expect(await status()).toMatchObject([{ words: 3 }]);

    await answer(text);
    expect(await meaningsOf("犬")).toEqual(["Hund"]);
    expect((await exported()).map((entry) => entry.word)).toEqual(["猫", "鳥"]);
    await answer([{ id: cat.id, word: "猫", meanings: ["Katze"] }, { id: bird.id, word: "鳥", remove: true }]);
    expect(await status()).toEqual([]);
    expect(await meaningsOf("猫", "eng")).toEqual(["cat"]);
  });

  it("ändert keine Wörter, die nicht neu sind oder deren ID nicht passt", async () => {
    await add("犬と猫。");
    const [dog] = await exported();
    const school = (await db.select().from(lemmas).where(eq(lemmas.baseForm, "学校")).get())!;
    const result = await answer([{ id: school.id, word: "学校", meanings: ["Fisch"] }, { id: dog.id, word: "猫", meanings: ["Katze"] }]);
    expect(result).toMatchObject({ changed: 0, answered: 0, skipped: { notNew: 2 } });
    expect(await meaningsOf("学校")).toEqual(["Schule"]);
    const response = await call("POST", "/api/admin/words/ai/import", { answer: "Das kann ich nicht." });
    expect([response.statusCode, response.json().error]).toEqual([422, "This is not an answer from the AI in the expected format"]);
  });

  it("berichtigt falsch getrennte Wörter an allen gleichen Stellen und merkt sich das", async () => {
    await add("犬小屋だ。", "犬がいる。", "犬小屋へ。");
    const dog = await word("犬");
    const place = dog.sentences.find((entry) => entry.text === "【犬】小屋だ。")!.place;
    const entry = {
      id: dog.id,
      word: "犬",
      meanings: ["Hund"],
      fix: [{ places: [place], surface: "犬小屋", word: "犬小屋", pos: "NOUN", reading: "いぬごや", meanings: ["Hundehütte"] }],
    };
    expect(await answer([entry], false)).toMatchObject({ moved: 2, changed: 1, skipped: { places: 0 } });
    await answer([entry]);
    expect(await textsOf("犬小屋")).toEqual(["犬小屋だ。:犬小屋", "犬小屋へ。:犬小屋"]);
    expect(await textsOf("犬")).toEqual(["犬がいる。:犬"]);
    expect(await meaningsOf("犬小屋")).toEqual(["Hundehütte"]);
    expect(await db.select().from(wordCorrections).all()).toMatchObject([{ before: 0, after: 2, surface: "犬小屋" }]);
    await add("犬小屋か。");
    expect(await textsOf("犬小屋")).toHaveLength(3);
  });

  it("ordnet ohne andere Zeichen nur die genannten Stellen um", async () => {
    await add("犬だ。", "犬か。");
    const dog = await word("犬");
    await answer([{ id: dog.id, word: "犬", meanings: ["Hund"], fix: [{ places: [dog.sentences[1].place], surface: "犬", word: "狗", pos: "NOUN", meanings: ["Köter"] }] }]);
    expect([await textsOf("犬"), await textsOf("狗")]).toEqual([["犬だ。:犬"], ["犬か。:犬"]]);
    expect(await db.select().from(wordCorrections).all()).toEqual([]);
  });

  it("nimmt keine Korrektur, die nicht im Satz steht", async () => {
    await add("犬だ。");
    const dog = await word("犬");
    const fix = { places: [dog.sentences[0].place], surface: "犬小屋", word: "犬小屋", pos: "NOUN", meanings: ["Hundehütte"] };
    expect(await answer([{ id: dog.id, word: "犬", meanings: ["Hund"], fix: [fix] }])).toMatchObject({ moved: 0, changed: 0, skipped: { invalid: 1 } });
    expect(await status()).toMatchObject([{ words: 1 }]);
  });

  it("lässt neue Wörter schon lernen und behält dabei den Lernstand", async () => {
    await add("犬だ。");
    const dog = await word("犬");
    await db.insert(learningProgress).values({ userId: 1, lemmaId: dog.id, status: "learning", correctCount: 3 }).run();
    const before = await db.select().from(learningProgress).all();
    await answer([{ id: dog.id, word: "犬", meanings: ["Hund"] }]);
    expect(await db.select().from(learningProgress).all()).toEqual(before);
  });

  it("macht auf Wunsch ohne KI weiter", async () => {
    await add("鳥だ。");
    expect((await call("DELETE", "/api/admin/words/ai?language=ja")).statusCode).toBe(204);
    expect(await status()).toEqual([]);
    await expect.poll(() => translated.join()).toContain("鳥");
  });

  it("macht nach einer Woche ohne Antwort von selbst weiter", async () => {
    await add("鳥だ。");
    const row = (await db.select().from(serverSettings).where(eq(serverSettings.key, "aiWaiting")).get())!;
    const { ids } = (row.value as { ja: { ids: number[] } }).ja;
    await db.update(serverSettings).set({ value: { ja: { ids, since: Date.now() - AI_WAIT_MS - 1000 } } }).where(eq(serverSettings.key, "aiWaiting")).run();
    const before = app;
    await open();
    expect(await status()).toEqual([]);
    await expect.poll(() => translated.join()).toContain("鳥");
    await before.close();
  });

  it("ist nur für Admins", async () => {
    const user = cookieOf(await call("POST", "/api/auth/sign-up/email", { username: "anna", password: "geheim123" }, ""));
    for (const [method, url] of [["GET", "/api/admin/words/ai"], ["POST", "/api/admin/words/ai"], ["GET", "/api/admin/words/ai/export?language=ja"], ["POST", "/api/admin/words/ai/import"], ["POST", "/api/admin/words/ai/checked"], ["DELETE", "/api/admin/words/ai?language=ja"]] as const) {
      expect((await call(method, url, undefined, user)).statusCode).toBe(403);
    }
  });
});
