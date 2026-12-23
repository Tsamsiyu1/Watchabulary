import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmas, occurrences, reviewLogs, subtitles, wordForms } from "../src/db/schema.js";
import { importSubtitles, replaceSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import type { AdminWord } from "../src/vocabulary/words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const known: Record<string, { text: string; pos: string }> = {
  あちっ: { text: "ouch, hot!", pos: "INTJ" },
  ちう: { text: "to suck", pos: "VERB" },
  犬: { text: "dog", pos: "NOUN" },
};
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    known[baseForm] ? { jmdictId: baseForm, reading: null, pos: known[baseForm].pos, meanings: [{ language: "eng", text: known[baseForm].text }] } : null,
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let user: string;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (method: Method, url: string, payload?: object, cookie = admin) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const list = async (filter = "all") => (await call("GET", `/api/admin/words?filter=${filter}`)).json() as { words: AdminWord[]; counts: Record<string, number> };
const find = async (baseForm: string, filter = "all"): Promise<AdminWord | undefined> => (await list(filter)).words.find((w) => w.baseForm === baseForm);
const srt = (lines: string[]) => lines.map((line, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},900\n${line}\n`).join("\n");
const add = async (number: number, ...lines: string[]) =>
  (await importSubtitles(db, tokenizer, dictionary, { content: srt(lines), media: { title: "Test", type: "anime" }, unit: { type: "episode", season: 1, number } })).mediaUnitId;
/** Alle Wörter in Reihenfolge: Grundform:Form */
const words = async (unitId: number) =>
  (
    await db
      .select({ base: lemmas.baseForm, surface: wordForms.surface, text: subtitles.text, start: occurrences.positionStart, end: occurrences.positionEnd })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .where(eq(subtitles.mediaUnitId, unitId))
      .orderBy(subtitles.number, occurrences.positionStart)
      .all()
  ).map((row) => {
    expect(row.text.slice(row.start, row.end)).toBe(row.surface);
    return `${row.base}:${row.surface}`;
  });
const preview = (id: number, query: Record<string, string>) => call("GET", `/api/admin/words/${id}/correction?${new URLSearchParams({ before: "0", after: "0", ...query })}`);
const correct = (id: number, change: object, cookie = admin) =>
  call("POST", `/api/admin/words/${id}/correction`, { before: 0, after: 0, reading: null, meanings: ["ouch"], skip: [], remember: true, pos: "INTJ", ...change }, cookie);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
  const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", { username, password: "geheim123" }, ""));
  admin = await signUp("marcel");
  user = await signUp("anna");
});

describe("Falsch erkannte Wörter", () => {
  const LINES = ["はーい ちょうど あちあちあちっ", "犬、あちっ", "犬ちっ"];

  it("zeigt vorher, wo dieselben Buchstaben stehen und was es zum richtigen Wort gibt", async () => {
    await add(1, ...LINES);
    const { id, occurrenceCount } = (await find("ちう"))!;
    expect(occurrenceCount).toBe(3);
    const found = (await preview(id, { before: "1", baseForm: "あちっ" })).json();
    expect(found).toMatchObject({
      surface: "あちっ",
      matching: { total: 2, places: [{ text: LINES[0], positionStart: 14, positionEnd: 16, source: expect.stringContaining("Test") }, { text: LINES[1] }] },
      other: { total: 1, places: [{ text: LINES[2] }] },
      existing: [],
      suggestion: { pos: "INTJ", meanings: ["ouch, hot!"] },
    });
    expect((await preview(id, { before: "50", baseForm: "あちっ" })).statusCode).toBe(409);
    expect((await preview(9999, { baseForm: "a" })).statusCode).toBe(404);
    expect((await call("GET", `/api/admin/words/${id}/correction?before=0&after=0&baseForm=a`, undefined, user)).statusCode).toBe(403);
    expect((await correct(id, { baseForm: "あちっ" }, user)).statusCode).toBe(403);
  });

  it("ändert alle passenden Stellen und lässt die anderen stehen", async () => {
    const unit = await add(1, ...LINES);
    const { id } = (await find("ちう"))!;
    const result = (await correct(id, { before: 1, baseForm: "あちっ" })).json();
    expect(result).toMatchObject({ moved: 2, word: { baseForm: "ちう", occurrenceCount: 1 }, target: { baseForm: "あちっ", occurrenceCount: 2, meanings: ["ouch"] } });
    // Das あ davor war im zweiten Satz ein eigenes Wort und ist jetzt Teil von あちっ
    expect(await words(unit)).toEqual(["はーい:はーい", "ちょうど:ちょうど", "あちっ:あちっ", "犬:犬", "あちっ:あちっ", "犬:犬", "ちう:ちっ"]);
  });

  it("teilt ein Wort auf, hinter dem zwei stecken", async () => {
    await add(1, "犬ちっ", "犬ちっ");
    const { id } = (await find("ちう"))!;
    const [first, second] = (await preview(id, { baseForm: "ちっ" })).json().matching.places;
    expect((await correct(id, { baseForm: "ちっ", meanings: ["tsk"], skip: [first.occurrenceId, second.occurrenceId] })).statusCode).toBe(409);
    expect((await correct(id, { baseForm: "ちっ", only: [] })).statusCode).toBe(409);
    expect((await correct(id, { baseForm: "ちっ", meanings: ["tsk"], skip: [second.occurrenceId] })).json()).toMatchObject({
      moved: 1,
      word: { occurrenceCount: 1, meanings: ["to suck"] },
      target: { baseForm: "ちっ", occurrenceCount: 1, meanings: ["tsk"] },
    });
    // Nur ein Teil geändert, also nichts für spätere Importe
    expect(await words(await add(2, "犬ちっ"))).toEqual(["犬:犬", "ちう:ちっ"]);
  });

  it("führt mit einem vorhandenen Wort zusammen und holt es zurück, falls es entfernt war", async () => {
    await add(1, ...LINES);
    const wrong = (await find("ちう"))!;
    const { target } = (await correct(wrong.id, { before: 1, baseForm: "あちっ", remember: false })).json();
    await app.inject({ method: "PATCH", url: "/api/admin/words", headers: { origin: ORIGIN, cookie: admin }, payload: { ids: [target.id], removed: true } });
    await add(2, "犬、あちっ");
    const found = (await preview(wrong.id, { before: "1", baseForm: "あちっ", occurrenceId: String((await preview(wrong.id, { baseForm: "x" })).json().matching.places[1].occurrenceId) })).json();
    expect(found.existing).toMatchObject([{ id: target.id, pos: "INTJ", meanings: ["ouch"], occurrenceCount: 2, removed: true }]);
    const again = (await correct(wrong.id, { before: 1, baseForm: "あちっ", occurrenceId: found.occurrenceId, meanings: ["ouch", "hot"] })).json();
    expect(again.target).toMatchObject({ id: target.id, removed: false, occurrenceCount: 3, meanings: ["ouch", "hot"] });
  });

  it("zerlegt neu, was von überdeckten Wörtern übrig bleibt", async () => {
    const unit = await add(1, "食べました犬");
    const { id } = (await find("食べる"))!;
    // 食べました wird zu 食べ, vom Rest bleibt, was die Textanalyse darin findet
    await correct(id, { after: -3, baseForm: "食べ", pos: "NOUN", meanings: ["eating"] });
    const rest = tokenizer.tokenize("ました").units.map((u) => `${u.baseForm}:${u.surface}`);
    expect(await words(unit)).toEqual(["食べ:食べ", ...rest, "犬:犬"]);
  });

  it("merkt sich die Korrektur für neue Folgen und neue Untertitel", async () => {
    const unit = await add(1, ...LINES);
    const { id } = (await find("ちう"))!;
    await correct(id, { before: 1, baseForm: "あちっ" });
    expect(await words(await add(2, "あちっ犬", "犬ちっ"))).toEqual(["あちっ:あちっ", "犬:犬", "犬:犬", "ちう:ちっ"]);
    await replaceSubtitles(db, tokenizer, dictionary, unit, srt([LINES[1]]));
    expect(await words(unit)).toEqual(["犬:犬", "あちっ:あちっ"]);

    // Ohne andere Buchstaben gilt sie für jede Form. Eine zweite Korrektur ersetzt die erste, zurück hebt sie auf.
    await correct(id, { baseForm: "ちっ", meanings: ["tsk"] });
    const tsk = (await find("ちっ"))!;
    await correct(tsk.id, { baseForm: "ちぇっ", meanings: ["tsk"] });
    expect(await words(await add(3, "犬ちっ", "犬、あちっ"))).toEqual(["犬:犬", "ちぇっ:ちっ", "犬:犬", "あちっ:あちっ"]);
    await correct((await find("ちぇっ"))!.id, { baseForm: "ちう", pos: "VERB", meanings: ["to suck"] });
    expect(await words(await add(4, "犬ちっ"))).toEqual(["犬:犬", "ちう:ちっ"]);
  });

  it.each(["form", "lemma"] as const)("nimmt den Lernstand mit, wenn das falsche Wort verschwindet (%s)", async (learningMode) => {
    await add(1, "犬、あちっ", "犬ちっ");
    await call("PUT", "/api/settings", { learningMode });
    const wrong = (await find("ちう"))!;
    const form = await db.select().from(wordForms).where(eq(wordForms.lemmaId, wrong.id)).get();
    await call("PUT", `/api/progress/${learningMode}/${learningMode === "form" ? form!.id : wrong.id}`, { status: "learning" });
    const { card } = (await call("GET", "/api/review/next")).json();
    expect(card.baseForm).toBe("ちう");
    await call("POST", `/api/review/${card.progressId}`, { rating: "good" });

    // Eine Stelle bleibt: Der Lernstand auch
    await correct(wrong.id, { before: 1, baseForm: "あちっ" });
    const progress = async () => await db.select().from(learningProgress).all();
    expect(await progress()).toMatchObject([learningMode === "form" ? { formId: form!.id } : { lemmaId: wrong.id }]);

    const target = (await find("あちっ"))!;
    await correct(wrong.id, { baseForm: "あちっ" });
    expect(await find("ちう")).toBeUndefined();
    const [moved, ...others] = await progress();
    expect(others).toEqual([]);
    expect(moved).toMatchObject({ id: card.progressId, status: "learning", correctCount: 1 });
    if (learningMode === "lemma") expect(moved.lemmaId).toBe(target.id);
    expect(await db.select().from(reviewLogs).all()).toHaveLength(1);
  });

  it("behält beim Zusammenführen den neueren Lernstand und alle Bewertungen", async () => {
    await add(1, "犬、あちっ", "犬ちっ");
    await call("PUT", "/api/settings", { learningMode: "lemma" });
    const wrong = (await find("ちう"))!;
    await correct(wrong.id, { before: 1, baseForm: "あちっ" });
    const target = (await find("あちっ"))!;
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    for (const [lemmaId, day, correctCount] of [[target.id, 1, 2], [wrong.id, 5, 7]]) {
      const { id } = await db.insert(learningProgress).values({ userId: 1, lemmaId, status: "learning", correctCount, lastSeenAt: at(day), card: { day } }).returning({ id: learningProgress.id }).get();
      await db.insert(reviewLogs).values({ userId: 1, progressId: id, rating: 3, state: 0, reviewedAt: at(day), log: {} }).run();
    }
    await db.insert(learningProgress).values({ userId: 2, lemmaId: wrong.id, status: "ignored" }).run();
    await correct(wrong.id, { baseForm: "あちっ" });
    expect(await db.select().from(learningProgress).where(eq(learningProgress.lemmaId, target.id)).all()).toMatchObject([{ userId: 1, correctCount: 7, card: { day: 5 } }]);
    expect(await db.select().from(reviewLogs).all()).toHaveLength(2);
  });
});

describe("Gemeldete Wörter", () => {
  async function report(note: string, cookie = user) {
    await call("PUT", "/api/settings", { learningMode: "lemma" }, cookie);
    const { id } = (await find("ちう"))!;
    await call("PUT", `/api/progress/lemma/${id}`, { status: "learning" }, cookie);
    const { card } = (await call("GET", "/api/review/next", undefined, cookie)).json();
    const [{ subtitleId, positionStart }] = card.examples;
    const response = await call("POST", `/api/review/${card.progressId}/report`, { reason: "meaning", note, subtitleId, positionStart }, cookie);
    return { id, card, response };
  }

  it("stehen mit Satz und Notiz unter „Needs attention“, auch mit Bedeutung", async () => {
    await add(1, "犬、あちっ");
    const before = (await list()).counts.attention;
    const { id, card, response } = await report("Fehlt da ein あ?");
    expect(response.statusCode).toBe(204);
    // Nur die eigene Karte
    expect((await call("POST", `/api/review/${card.progressId}/report`, { reason: "word" })).statusCode).toBe(404);
    expect((await call("POST", `/api/review/${card.progressId}/report`, { reason: "word", note: "a".repeat(501) }, user)).statusCode).toBe(400);

    expect((await call("POST", `/api/review/${card.progressId}/report`, { reason: "quatsch" }, user)).statusCode).toBe(400);
    const page = await list("attention");
    expect(page.counts.attention).toBe(before + 1);
    expect(page.words[0]).toMatchObject({ id, meanings: ["to suck"], reports: [{ user: "anna", reason: "meaning", note: "Fehlt da ein あ?", example: { text: "犬、あちっ", positionStart: 3 } }] });

    await report("Zweite Meldung ersetzt die erste");
    expect((await find("ちう"))!.reports).toMatchObject([{ note: "Zweite Meldung ersetzt die erste" }]);
    expect((await call("DELETE", `/api/admin/words/${id}/reports`, undefined, user)).statusCode).toBe(403);
    expect((await call("DELETE", `/api/admin/words/${id}/reports`)).statusCode).toBe(204);
    expect((await list()).counts.attention).toBe(before);
  });

  it("sind mit der Korrektur erledigt, aber nur an den geänderten Stellen", async () => {
    await add(1, "犬、あちっ", "犬ちっ");
    const { id } = await report("");
    const { example } = (await find("ちう"))!.reports[0];
    const other = (await preview(id, { baseForm: "x" })).json().matching.places.find((p: { occurrenceId: number }) => p.occurrenceId !== example!.occurrenceId);
    await correct(id, { baseForm: "ちっ", occurrenceId: other.occurrenceId, skip: [example!.occurrenceId] });
    expect((await find("ちう"))!.reports).toHaveLength(1);
    await correct(id, { baseForm: "ちっ" });
    expect((await list("attention")).words.flatMap((w) => w.reports)).toEqual([]);
  });

  it("speichern Angriffe in Eingabefeldern nur als Text", async () => {
    await add(1, "犬、あちっ");
    const attack = `'); DROP TABLE lemmas; -- " <img src=x onerror=alert(1)>`;
    const { id } = await report(attack);
    expect((await find("ちう"))!.reports).toMatchObject([{ note: attack }]);
    expect((await preview(id, { baseForm: attack })).json().existing).toEqual([]);
    const { target } = (await correct(id, { baseForm: attack, reading: attack, meanings: [attack] })).json();
    expect(target).toMatchObject({ baseForm: attack, reading: attack, meanings: [attack] });
    expect((await list()).words.map((w) => w.baseForm).sort()).toEqual([attack, "あ", "犬"].sort());
    expect((await correct(id, { baseForm: "a", pos: "NOUN' OR 1=1" })).statusCode).toBe(400);
    expect((await call("GET", `/api/admin/words/${encodeURIComponent("1 OR 1=1")}/correction?before=0&after=0&baseForm=a`)).statusCode).toBe(400);
  });
});
