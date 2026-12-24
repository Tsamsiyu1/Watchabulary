import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, occurrences, users, wordForms, wordReports } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import type { WordImportResult } from "../src/vocabulary/word-import.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const known: Record<string, [english: string, german?: string]> = { 犬: ["dog", "Spion"], 猫: ["cat"], 待つ: ["to wait", "warten"] };
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    known[baseForm]
      ? { jmdictId: baseForm, reading: null, meanings: known[baseForm].map((text, i) => ({ language: i ? "ger" : "eng", text: text! })) }
      : null,
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let user: string;

const call = (method: "GET" | "POST", url: string, cookie = admin, payload?: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const upload = (content: unknown, { apply = true, cookie = admin } = {}) => {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(typeof content === "string" ? content : JSON.stringify(content));
  const payload = Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="w.json"\r\n\r\n'), body, Buffer.from("\r\n--x--\r\n")]);
  return app.inject({
    method: "POST",
    url: `/api/admin/words/import${apply ? "?apply=true" : ""}`,
    headers: { origin: ORIGIN, cookie, "content-type": "multipart/form-data; boundary=x" },
    payload,
  });
};
const load = async (content: unknown, options?: { apply: boolean }): Promise<WordImportResult> => {
  const response = await upload(content, options);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const corrections = (...items: object[]) => ({ format: "watchabulary-corrections", version: 1, language: "ja", native: "de", corrections: items });
const lemma = (baseForm: string) => ({ id: 999, baseForm, pos: "NOUN" });
const word = async (baseForm: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, baseForm)).get())!;
const meaningsOf = async (baseForm: string, language = "ger") =>
  (await db.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, (await word(baseForm)).id)).orderBy(lemmaMeanings.position).all())
    .filter((row) => row.language === language)
    .map((row) => row.meaning);
const exported = async () => (await call("GET", "/api/admin/words/export")).rawPayload;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
  const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" }));
  admin = await signUp("marcel");
  user = await signUp("anna");
  await importSubtitles(db, tokenizer, dictionary, {
    content: "1\n00:00:01,000 --> 00:00:02,000\n犬と猫。\n\n2\n00:00:03,000 --> 00:00:04,000\n犬だ。\n",
    media: { title: "Test", type: "anime" },
    unit: { type: "episode", season: 1, number: 1 },
  });
});

describe("Wörter exportieren und importieren", () => {
  it("ist nur für Admins", async () => {
    expect((await call("GET", "/api/admin/words/export", user)).statusCode).toBe(403);
    expect((await upload(corrections(), { cookie: user })).statusCode).toBe(403);
  });

  it("exportiert Wörter mit Sätzen, aber ohne Konten und Lernstand", async () => {
    const data = JSON.parse(gunzipSync(await exported()).toString());
    expect(data).toMatchObject({ format: "watchabulary-words", version: 1, media: [{ title: "Test" }], subtitles: [{ text: "犬と猫。" }, { text: "犬だ。" }] });
    expect(data.lemma_meanings.map((m: { meaning: string }) => m.meaning)).toContain("Spion");
    expect(Object.keys(data).sort()).toEqual(
      ["createdAt", "format", "lemma_meanings", "lemmas", "line_translations", "media", "media_units", "occurrences", "subtitles", "version", "word_forms"],
    );
    expect(JSON.stringify(data)).not.toMatch(/marcel|jellyfin/);
  });

  it("exportiert auf Wunsch nur eine Serie, eine Staffel oder eine Folge", async () => {
    const add = (text: string, title: string, unit: { type: string; season?: number; number?: number }) =>
      importSubtitles(db, tokenizer, dictionary, { content: `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`, media: { title, type: "anime" }, unit });
    const second = await add("鳥だ。", "Test", { type: "episode", season: 2, number: 1 });
    await add("馬だ。", "Test", { type: "special" });
    const film = await add("犬と魚。", "Film", { type: "movie" });
    const load = async (query: string) => {
      const response = await call("GET", `/api/admin/words/export?${query}`);
      expect(response.statusCode, response.body).toBe(200);
      return JSON.parse(gunzipSync(response.rawPayload).toString());
    };
    const texts = async (query: string) => (await load(query)).subtitles.map((line: { text: string }) => line.text);

    expect(await texts(`media=${second.mediaId}`)).toEqual(["犬と猫。", "犬だ。", "鳥だ。", "馬だ。"]);
    expect(await texts(`media=${second.mediaId}&season=1`)).toEqual(["犬と猫。", "犬だ。"]);
    expect(await texts(`media=${second.mediaId}&season=none`)).toEqual(["馬だ。"]);
    expect(await texts(`unit=${second.mediaUnitId}`)).toEqual(["鳥だ。"]);

    const data = await load(`media=${film.mediaId}`);
    expect(data).toMatchObject({ media: [{ title: "Film" }], media_units: [{ id: film.mediaUnitId }], subtitles: [{ text: "犬と魚。" }] });
    const words = data.lemmas.map((entry: { base_form: string }) => entry.base_form);
    expect(words).toEqual(expect.arrayContaining(["犬", "魚"]));
    expect(words).not.toContain("猫");
    const lemmaIds = new Set(data.lemmas.map((entry: { id: number }) => entry.id));
    expect(data.lemma_meanings.length).toBeGreaterThan(0);
    expect([...data.lemma_meanings, ...data.word_forms].every((row: { lemma_id: number }) => lemmaIds.has(row.lemma_id))).toBe(true);
    const formIds = new Set(data.word_forms.map((row: { id: number }) => row.id));
    expect(data.occurrences.every((row: { form_id: number }) => formIds.has(row.form_id))).toBe(true);

    for (const [query, code] of [["media=999", 404], [`media=${film.mediaId}&season=1`, 404], ["unit=x", 400], ["season=1", 400], ["media=1&unit=1", 400]] as const) {
      expect((await call("GET", `/api/admin/words/export?${query}`)).statusCode, query).toBe(code);
    }
  });

  it("ändert mit dem eigenen Export nichts und macht damit spätere Änderungen rückgängig", async () => {
    const file = await exported();
    expect(await load(file)).toMatchObject({ changed: 0, removed: 0, restored: 0, skipped: { unknown: 0 } });

    await load(corrections({ lemma: lemma("犬"), action: "meanings", reading: "わんこ", meanings: ["Hund"] }, { lemma: lemma("猫"), action: "remove" }));
    await load(corrections({ lemma: lemma("猫"), action: "meanings", meanings: ["Katze"] }));
    expect(await load(file)).toMatchObject({ changed: 2, restored: 1 });
    expect(await meaningsOf("犬")).toEqual(["Spion"]);
    // 猫 hatte vorher keine deutsche Bedeutung
    expect(await meaningsOf("猫")).toEqual([]);
    expect(await meaningsOf("猫", "eng")).toEqual(["cat"]);
    expect((await word("猫")).removed).toBe(false);
  });

  it("liest auch den Export über die Konsole ohne Kennung", async () => {
    const { format: _, version: __, ...tables } = JSON.parse(gunzipSync(await exported()).toString());
    expect((await load(tables)).unchanged).toBe(tables.lemmas.length);
  });

  it("zeigt in der Vorschau dasselbe Ergebnis, ohne etwas zu speichern", async () => {
    const file = corrections(
      { lemma: lemma("犬"), action: "meanings", meanings: [" Hund ", "Hund", "Köter"], previous: ["Spion"], note: "Tier" },
      { lemma: lemma("鳥"), action: "remove" },
    );
    const preview = await load(file, { apply: false });
    expect(preview).toMatchObject({
      applied: false,
      changed: 1,
      skipped: { unknown: 1 },
      changes: [{ baseForm: "犬", action: "change", reading: null, meanings: { before: ["Spion"], after: ["Hund", "Köter"] }, note: "Tier" }],
      skippedWords: [{ baseForm: "鳥", reason: "unknown" }],
    });
    expect(await meaningsOf("犬")).toEqual(["Spion"]);

    expect(await load(file)).toEqual({ ...preview, applied: true });
    expect(await meaningsOf("犬")).toEqual(["Hund", "Köter"]);
    expect(await meaningsOf("犬", "eng")).toEqual(["dog"]);
    expect(await load(file)).toMatchObject({ changed: 0, unchanged: 1 });
  });

  it("lässt Wörter, die inzwischen von Hand geändert wurden", async () => {
    const result = await load(corrections({ lemma: lemma("犬"), action: "meanings", meanings: ["Hund"], previous: ["Agent"] }));
    expect(result).toMatchObject({ changed: 0, skipped: { changed: 1 } });
    expect(await meaningsOf("犬")).toEqual(["Spion"]);
  });

  it("behält den Lernstand und erledigt Meldungen", async () => {
    const { id: userId } = (await db.select().from(users).where(eq(users.username, "anna")).get())!;
    const { id: lemmaId } = await word("犬");
    await db.insert(learningProgress).values({ userId, lemmaId, status: "known", correctCount: 7 }).run();
    await db.insert(wordReports).values({ userId, lemmaId, reason: "meaning" }).run();
    const before = await db.select().from(learningProgress).all();

    await load(corrections({ lemma: lemma("犬"), action: "meanings", meanings: ["Hund"] }));
    await load(corrections({ lemma: lemma("犬"), action: "remove" }));
    expect(await db.select().from(learningProgress).all()).toEqual(before);
    expect(await db.select().from(wordReports).all()).toEqual([]);
  });

  it("ordnet einzelne Stellen einem anderen Wort zu, auch bei anderen IDs", async () => {
    const place = { occurrenceId: 4711, text: "犬だ。", positionStart: 0, positionEnd: 1 };
    const file = corrections({
      lemma: lemma("犬"),
      action: "reassign",
      target: { baseForm: "狗", pos: "NOUN", reading: "いぬ", meanings: ["Köter"] },
      before: 0,
      after: 0,
      places: [place, { ...place, text: "犬です。" }],
    });
    const preview = await load(file, { apply: false });
    expect(preview).toMatchObject({ moved: 1, skipped: { places: 1 }, changes: [{ action: "reassign", target: "狗", places: 1 }] });
    expect(await word("狗")).toBeUndefined();

    await load(file);
    const placesOf = async (baseForm: string) =>
      (await db.select().from(occurrences).innerJoin(wordForms, eq(occurrences.formId, wordForms.id)).where(eq(wordForms.lemmaId, (await word(baseForm)).id)).all()).length;
    expect([await placesOf("犬"), await placesOf("狗")]).toEqual([1, 1]);
    expect(await meaningsOf("狗")).toEqual(["Köter"]);
    // Noch einmal: schon erledigt
    expect(await load(file)).toMatchObject({ moved: 0, unchanged: 0, skipped: { places: 1 } });
  });

  it("lässt die Bedeutungen des richtigen Worts, wenn die Datei keine nennt", async () => {
    const reassign = (baseForm: string) =>
      corrections({ lemma: lemma("犬"), action: "reassign", target: { baseForm, pos: "NOUN" }, before: 0, after: 0, places: [{ text: "犬だ。", positionStart: 0, positionEnd: 1 }] });
    await load(reassign("猫"));
    expect(await meaningsOf("猫", "eng")).toEqual(["cat"]);
    await load({ ...reassign("待つ"), corrections: [{ ...reassign("待つ").corrections[0], lemma: lemma("猫") }] });
    expect(await meaningsOf("待つ")).toEqual(["warten"]);
  });

  it("lehnt andere und beschädigte Dateien ab", async () => {
    const errorOf = async (content: unknown) => {
      const response = await upload(content);
      expect(response.statusCode).toBe(422);
      return response.json().error;
    };
    expect(await errorOf("kein JSON")).toBe("This file contains no words from Watchabulary");
    expect(await errorOf({ format: "watchabulary-backup" })).toBe("This file contains no words from Watchabulary");
    expect(await errorOf({ ...corrections(), version: 2 })).toMatch(/newer version/);
    expect(await errorOf(corrections({ lemma: lemma("犬"), action: "meanings", meanings: [" "] }))).toBe("This file is damaged and cannot be imported (corrections.0.meanings)");
  });
});
