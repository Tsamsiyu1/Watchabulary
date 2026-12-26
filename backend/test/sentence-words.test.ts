import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import type { Db } from "../src/db/index.js";
import { lemmas } from "../src/db/schema.js";
import { eq } from "drizzle-orm";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { TextAnalyzer } from "../src/lib/analyzer.js";
import { EnglishTokenizer } from "../src/lib/english/tokenize.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import type { LearnerWord as SentenceWord } from "../src/vocabulary/sentence-words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const dictionaryOf = (entries: Record<string, [language: string, text: string][]>): Dictionary => ({
  lookup: async (baseForm) =>
    entries[baseForm] ? { jmdictId: null, reading: null, meanings: entries[baseForm].map(([language, text]) => ({ language, text })) } : null,
});

const JAPANESE = dictionaryOf({
  猫: [["ger", "Katze"], ["eng", "cat"]],
  魚: [["eng", "fish"]],
  を: [["eng", "indicates direct object of action"]],
  食べる: [["ger", "essen"], ["eng", "to eat"]],
});
const ENGLISH = dictionaryOf({ dog: [["ger", "Hund"]], run: [["ger", "laufen"]], the: [["ger", "der"], ["ger", "die"]] });

describe("Wörter im Satz der Lernkarte", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  beforeEach(async () => {
    db = await createTestDb();
    app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }) });
    cookie = await signUp("marcel");
  });

  const signUp = async (username: string) =>
    cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
  const importLine = (analyzer: TextAnalyzer, dictionary: Dictionary, text: string) =>
    importSubtitles(db, analyzer, dictionary, { content: `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`, media: { title: "Test", type: "movie" }, unit: { type: "movie" } });
  const learn = (nativeLanguage: string, learningLanguage: string) =>
    app.inject({ method: "PUT", url: "/api/settings", headers: { cookie, origin: ORIGIN }, payload: { nativeLanguage, learningLanguage } });
  const get = (id: number | string, headers: Record<string, string> = { cookie }) => app.inject({ url: `/api/subtitles/${id}/words`, headers });
  const words = async () => (await get(1)).json<SentenceWord[]>();

  it("liefert japanische Wörter mit Bedeutungen in der eigenen Sprache", async () => {
    const text = "猫が魚を食べました。";
    await importLine(tokenizer, JAPANESE, text);

    await learn("de", "ja");
    const german = await words();
    expect(german.map((word) => word.text)).toEqual(["猫", "が", "魚", "を", "食べました"]);
    for (const word of german) expect(text.slice(word.start, word.end)).toBe(word.text);
    expect(german[0]).toMatchObject({ reading: "ねこ", meanings: ["Katze"], functionWord: false });
    // Ohne deutsche Bedeutung die englische
    expect(german[2].meanings).toEqual(["fish"]);
    expect(german[3]).toMatchObject({ functionWord: true, meanings: ["indicates direct object of action"] });
    expect(german[4]).toMatchObject({ baseForm: "食べる", reading: "たべる", meanings: ["hat gegessen"], baseMeanings: ["essen"] });
    expect(german[4].grammar).toBeTruthy();

    await learn("en", "ja");
    const english = await words();
    expect(english[0].meanings).toEqual(["cat"]);
    expect(english[4]).toMatchObject({ meanings: ["ate"], baseMeanings: ["to eat"] });
  });

  it("liefert englische Wörter mit deutschen Bedeutungen", async () => {
    await importLine(await EnglishTokenizer.create(), ENGLISH, "The dogs were running.");
    await learn("de", "en");
    const found = await words();
    expect(found.map((word) => [word.start, word.baseForm, word.meanings, word.functionWord])).toEqual([
      [0, "the", ["der", "die"], true],
      [4, "dog", ["Hund"], false],
      [9, "be", [], true],
      [14, "run", ["laufen"], false],
    ]);
  });

  it("lässt entfernte Wörter weg", async () => {
    await importLine(tokenizer, JAPANESE, "猫がいた。");
    await db.update(lemmas).set({ removed: true }).where(eq(lemmas.baseForm, "猫")).run();
    expect((await words()).map((word) => word.text)).toEqual(["が", "いた"]);
  });

  it("zeigt nur Sätze, die der Nutzer sehen darf", async () => {
    await importLine(tokenizer, JAPANESE, "猫がいた。");
    expect((await get(1, {})).statusCode).toBe(401);
    expect((await get("x")).statusCode).toBe(400);
    expect((await get(999)).statusCode).toBe(404);
    // Satz in einer anderen als der Lernsprache
    await learn("de", "en");
    expect((await get(1)).statusCode).toBe(404);
  });
});
