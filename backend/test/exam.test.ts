import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lineTranslations, mediaUnits, reviewLogs, subtitles, users, wordForms, type ExamTaskType } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { TextAnalyzer } from "../src/lib/analyzer.js";
import { EnglishTokenizer } from "../src/lib/english/tokenize.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { EXAM_MAX_WORDS, finishBrushUpWord, finishExamWord, getBrushUp, getExam } from "../src/review/exam.js";
import { isSimilar, pickSentences } from "../src/review/sentence-choice.js";
import { startStudy } from "../src/study/studies.js";
import { createDeeplClient } from "../src/translation/deepl.js";
import { createLineTranslator } from "../src/translation/line-translator.js";
import { answerCard, EXAM_MIN_WORDS, getReviewCounts, ratings } from "../src/review/review.js";
import { buildApp } from "../src/server/app.js";
import { getExamTasks, setExamTasks, setLanguages } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createBackup } from "../src/backup/create.js";
import { restoreBackup } from "../src/backup/restore.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:${10 + i},000 --> 00:00:${10 + i},900\n${text}\n`).join("\n");
const WORDS = ["猫", "犬", "鳥", "魚", "馬", "牛", "山", "川", "海", "空", "花", "木", "雨", "雪", "本", "車", "駅", "店", "町", "村", "肉", "米", "水", "茶"];
/** 山 und 川 heißen hier gleich, damit eine falsche Antwort nicht auch stimmt */
const dictionary: Dictionary = {
  async lookup(baseForm) {
    const text = ["山", "川"].includes(baseForm) ? "landscape" : `meaning of ${baseForm}`;
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text }, { language: "ger", text: `de ${text}` }] };
  },
};

const start = new Date("2027-01-04T08:00:00Z");
const later = new Date(start.getTime() + 60 * 60_000);
const scope = (extra: Partial<Parameters<typeof getExam>[2]> = {}) => ({ mode: "form" as "form" | "lemma", dayStart: new Date("2027-01-04T00:00:00Z"), now: later, ...extra });

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let unitId: number;

const importLines = async (lines: string[], analyzer: TextAnalyzer = tokenizer, title = "Test") =>
  (await importSubtitles(db, analyzer, dictionary, { content: srt(lines), media: { title, type: "anime" }, unit: { type: "episode", season: 1, number: 1 } })).mediaUnitId;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  unitId = await importLines(WORDS.map((word) => `${word}がいます。`));
});

/** Bringt Wörter durch die Lernschritte und liefert ihre Karten */
async function practise(words: string[], { mode = "form" as "form" | "lemma", rating = ratings.easy as (typeof ratings)[keyof typeof ratings], at = start, user = userId } = {}) {
  const ids: number[] = [];
  for (const [index, word] of words.entries()) {
    const form = (await db.select().from(wordForms).where(eq(wordForms.surface, word)).get())!;
    const target = mode === "form" ? form.id : form.lemmaId;
    await setProgress(db, user, mode, target, "learning");
    const rows = await db.select().from(learningProgress).where(eq(learningProgress.userId, user)).all();
    const { id } = rows.find((row) => (mode === "form" ? row.formId : row.lemmaId) === target)!;
    await answerCard(db, user, id, rating, new Date(at.getTime() + index * 1000));
    ids.push(id);
  }
  return ids;
}
const progressOf = async (id: number) => (await db.select().from(learningProgress).where(eq(learningProgress.id, id)).get())!;

describe("Prüfung", () => {
  it("erscheint erst ab genügend fertig geübten Wörtern", async () => {
    await practise(WORDS.slice(0, EXAM_MIN_WORDS - 1));
    // Noch in den Lernschritten, zählt nicht
    await practise([WORDS[10]], { rating: ratings.again });
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: 0 });
    expect(await getExam(db, userId, scope())).toEqual([]);

    await practise([WORDS[11]]);
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: EXAM_MIN_WORDS });
    const tasks = await getExam(db, userId, scope());
    expect(tasks.map((task) => task.card.text).sort()).toEqual([...WORDS.slice(0, EXAM_MIN_WORDS - 1), WORDS[11]].sort());
  });

  it("mischt Lückentext und Auswahl, mit genau einer richtigen Antwort", async () => {
    await practise(WORDS.slice(0, 12));
    const tasks = await getExam(db, userId, scope());
    const count = (kind: string) => tasks.filter((task) => task.kind === kind).length;
    expect([count("gap"), count("meaning"), count("word")]).toEqual([6, 3, 3]);
    for (const { kind, card, options, answer } of tasks) {
      if (kind === "gap") {
        expect(options).toEqual([]);
        continue;
      }
      expect(options).toHaveLength(4);
      expect(new Set(options.map((option) => option.text)).size).toBe(4);
      expect(options[answer].text).toBe(kind === "meaning" ? card.meanings.join(", ") : card.text);
      const twin = { 山: "川", 川: "山" }[card.text];
      if (twin) expect(options.map((option) => option.text)).not.toContain(twin);
    }
  });

  it("stellt nur die gewünschten Aufgabenarten", async () => {
    await practise(WORDS.slice(0, 8));
    const kinds = async () => (await getExam(db, userId, scope())).map((task) => task.kind).sort();
    await setExamTasks(db, userId, ["gap"]);
    expect(await kinds()).toEqual(Array(8).fill("gap"));
    await setExamTasks(db, userId, ["choice"]);
    expect(await kinds()).toEqual([...Array(4).fill("meaning"), ...Array(4).fill("word")]);

    const backup = await createBackup(db, userId);
    await setExamTasks(db, userId, ["gap", "choice"]);
    await restoreBackup(db, userId, backup, { toolsFor: async () => ({ tokenizer, dictionary }), replace: true, trusted: true });
    expect(await getExamTasks(db, userId)).toEqual(["choice"]);
  });

  it("nimmt höchstens die zuletzt geübten Wörter", async () => {
    await practise(WORDS);
    const tasks = await getExam(db, userId, scope());
    expect(tasks.map((task) => task.card.text).sort()).toEqual(WORDS.slice(-EXAM_MAX_WORDS).sort());
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: WORDS.length });
  });

  it("lässt den Lernplan bei einer richtigen Antwort und fragt das Wort nicht noch einmal", async () => {
    const [id] = await practise(WORDS.slice(0, 6));
    const before = await progressOf(id);
    expect(await finishExamWord(db, userId, id, true, later)).toBe(true);
    expect(await progressOf(id)).toEqual({ ...before, examPassedAt: later });
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: 5 });
    expect((await getExam(db, userId, scope())).map((task) => task.card.progressId)).not.toContain(id);
  });

  it("schickt ein nicht gewusstes Wort zurück in die Lernschritte und danach wieder in die Prüfung", async () => {
    const [id] = await practise(WORDS.slice(0, 5));
    await finishExamWord(db, userId, id, false, later);
    // Doppelt gesendet zählt nur einmal
    await finishExamWord(db, userId, id, false, later);
    const wrong = await progressOf(id);
    expect(wrong).toMatchObject({ wrongCount: 1, examPassedAt: null, card: { state: 3 } });
    expect(wrong.nextReviewAt!.getTime() - later.getTime()).toBeLessThanOrEqual(20 * 60_000);
    expect(await db.select().from(reviewLogs).where(eq(reviewLogs.progressId, id)).all()).toHaveLength(2);
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: 0, learningSoon: 1 });

    await answerCard(db, userId, id, ratings.good, new Date(later.getTime() + 20 * 60_000));
    expect(await getReviewCounts(db, userId, scope({ now: new Date(later.getTime() + 21 * 60_000) }))).toMatchObject({ exam: 5 });
  });

  it("steht in der Sicherung", async () => {
    const [id] = await practise(WORDS.slice(0, 5));
    await finishExamWord(db, userId, id, true, later);
    await restoreBackup(db, userId, await createBackup(db, userId), { toolsFor: async () => ({ tokenizer, dictionary }), replace: true, trusted: true });
    const passed = (await db.select().from(learningProgress).all()).filter((row) => row.examPassedAt);
    expect(passed.map((row) => row.examPassedAt)).toEqual([later]);
  });

  it("prüft ein gewusstes Wort wieder, wenn es im Trainer vergessen wurde", async () => {
    const [id] = await practise(WORDS.slice(0, 5));
    await finishExamWord(db, userId, id, true, later);
    await answerCard(db, userId, id, ratings.again, later);
    expect((await progressOf(id)).examPassedAt).toBeNull();
  });

  it("fragt fällige Wiederholungen nicht ab, die kommen zuerst im Trainer", async () => {
    await practise(WORDS.slice(0, 5));
    const nextYear = new Date("2028-01-04T08:00:00Z");
    expect(await getReviewCounts(db, userId, scope({ now: nextYear }))).toMatchObject({ exam: 0, review: 5 });
  });

  it("beschränkt sich auf die gewählte Folge, auch nach der Vorbereitung darauf", async () => {
    const other = await importLines(["桜が咲く。"], tokenizer, "Andere");
    await practise([...WORDS.slice(0, 5), "桜"]);
    expect(await getExam(db, userId, scope({ mediaUnitId: unitId }))).toHaveLength(5);
    expect(await getExam(db, userId, scope({ mediaUnitId: other }))).toEqual([]);
    expect(await getReviewCounts(db, userId, scope({ mediaUnitId: unitId, cards: [], cardsInOrder: true }))).toMatchObject({ exam: 5 });
  });

  it("geht auch nach Grundformen und für Englisch", async () => {
    await practise(WORDS.slice(0, 5), { mode: "lemma" });
    expect(await getExam(db, userId, scope({ mode: "lemma" }))).toHaveLength(5);

    await importLines(["The cat ate bread.", "A dog drinks water.", "The bird found a tree."], await EnglishTokenizer.create(), "English");
    await setLanguages(db, userId, { native: "de", learning: "en" });
    await practise(["cat", "bread", "dog", "water", "bird", "tree"]);
    const tasks = await getExam(db, userId, scope());
    expect(tasks.map((task) => task.card.text).sort()).toEqual(["bird", "bread", "cat", "dog", "tree", "water"]);
    const meaning = tasks.find((task) => task.kind === "meaning")!;
    expect(meaning.options.every((option) => option.text.startsWith("de "))).toBe(true);
  });

  it("läuft über die API und nur mit eigenen Karten", async () => {
    const app: FastifyInstance = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    const signUp = async (username: string) =>
      cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
    const cookie = await signUp("anna");
    const stranger = await signUp("berta");
    const send = (id: number, payload: object, as = cookie) => app.inject({ method: "POST", url: `/api/exam/${id}`, headers: { cookie: as, origin: ORIGIN }, payload });
    const anna = (await db.select().from(users).where(eq(users.username, "anna")).get())!.id;
    await setLanguages(db, anna, { native: "en", learning: "ja" });
    await practise(WORDS.slice(0, 5), { user: anna, at: new Date(Date.now() - 60_000) });

    const tasks = (await app.inject({ url: "/api/exam", headers: { cookie } })).json();
    expect(tasks).toHaveLength(5);
    expect(tasks[0].card.examples[0].furigana).toBeInstanceOf(Array);
    const { progressId } = tasks[0].card;
    expect((await send(progressId, {})).statusCode).toBe(400);
    expect((await send(progressId, { passed: true }, stranger)).statusCode).toBe(404);
    expect((await send(progressId, { passed: true })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/exam", headers: { cookie } })).json()).toEqual([]);
    expect((await app.inject({ url: "/api/exam" })).statusCode).toBe(401);
  });
});

describe("Auffrischen", () => {
  const wordsOf = async (extra = {}) => (await getBrushUp(db, userId, scope(extra))).map((task) => task.card.text).sort();

  it("geht schon ab einem Wort und auch mit geprüften, aber nicht mit fälligen oder angefangenen", async () => {
    const [id] = await practise([WORDS[0]]);
    await practise([WORDS[1]], { rating: ratings.again });
    await finishExamWord(db, userId, id, true, later);
    expect(await wordsOf()).toEqual([WORDS[0]]);
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ exam: 0, brushUp: 1 });
    const nextYear = scope({ now: new Date("2028-01-04T08:00:00Z") });
    expect(await getBrushUp(db, userId, nextYear)).toEqual([]);
    expect(await getReviewCounts(db, userId, nextYear)).toMatchObject({ brushUp: 0 });
  });

  it("ändert bei einer richtigen Antwort nichts am Lernplan", async () => {
    const [id] = await practise([WORDS[0]]);
    const before = await progressOf(id);
    expect(await finishBrushUpWord(db, userId, id, true, later)).toBe(true);
    expect(await progressOf(id)).toEqual({ ...before, lastSeenAt: later });
    expect(await db.select().from(reviewLogs).all()).toHaveLength(1);
  });

  it("zieht ein vergessenes Wort nach vorne, ohne von vorne anzufangen", async () => {
    const [id] = await practise([WORDS[0]]);
    await finishBrushUpWord(db, userId, id, false, later);
    const wrong = await progressOf(id);
    expect(wrong).toMatchObject({ wrongCount: 1, status: "learning", card: { state: 3, reps: 2 } });
    expect(wrong.nextReviewAt!.getTime() - later.getTime()).toBeLessThanOrEqual(20 * 60_000);
    expect(await wordsOf()).toEqual([]);
  });

  it("nimmt zuerst, was am ehesten vergessen ist, und in der nächsten Runde andere Wörter", async () => {
    await practise(WORDS.slice(0, -1));
    // „Good“ nach den Lernschritten wartet viel kürzer als „Easy“, nach derselben Zeit ist davon also mehr vergessen
    const [short] = await practise(WORDS.slice(-1), { rating: ratings.again });
    for (const minutes of [2, 13, 24]) await answerCard(db, userId, short, ratings.good, new Date(start.getTime() + minutes * 60_000));
    const { card, nextReviewAt } = await progressOf(short);
    expect(card).toMatchObject({ state: 2 });
    const now = new Date(nextReviewAt!.getTime() - 60_000);

    const first = await getBrushUp(db, userId, scope({ now }));
    expect(first).toHaveLength(EXAM_MAX_WORDS);
    expect(first.map((task) => task.card.progressId)).toContain(short);
    for (const task of first) await finishBrushUpWord(db, userId, task.card.progressId, true, now);
    const second = await getBrushUp(db, userId, scope({ now }));
    const seen = new Set(first.map((task) => task.card.text));
    expect(second.filter((task) => !seen.has(task.card.text))).toHaveLength(WORDS.length - EXAM_MAX_WORDS);
  });

  it("beschränkt sich auf die gewählte Folge", async () => {
    const other = await importLines(["桜が咲く。"], tokenizer, "Andere");
    await practise([...WORDS.slice(0, 3), "桜"]);
    expect(await wordsOf({ mediaUnitId: other })).toEqual(["桜"]);
    expect(await wordsOf()).toHaveLength(4);
  });

  it("stellt einen Lückentext, wenn es für die Auswahl keine falschen Antworten gibt", async () => {
    await practise([WORDS[0]]);
    await setExamTasks(db, userId, ["choice"]);
    expect((await getBrushUp(db, userId, scope())).map((task) => task.kind)).toEqual(["gap"]);
  });

  it("läuft über die API und nur mit eigenen Karten", async () => {
    const app: FastifyInstance = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    const signUp = async (username: string) =>
      cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
    const cookie = await signUp("anna");
    const stranger = await signUp("berta");
    const anna = (await db.select().from(users).where(eq(users.username, "anna")).get())!.id;
    await setLanguages(db, anna, { native: "en", learning: "ja" });
    const [id] = await practise(WORDS.slice(0, 2), { user: anna, at: new Date(Date.now() - 60_000) });
    const send = (as: string) => app.inject({ method: "POST", url: `/api/brush-up/${id}`, headers: { cookie: as, origin: ORIGIN }, payload: { passed: true } });

    expect((await app.inject({ url: "/api/brush-up", headers: { cookie } })).json()).toHaveLength(2);
    expect((await send(stranger)).statusCode).toBe(404);
    expect((await send(cookie)).statusCode).toBe(204);
    // Anders als nach der Prüfung bleibt das Wort dabei
    expect((await app.inject({ url: "/api/brush-up", headers: { cookie } })).json()).toHaveLength(2);
    expect((await app.inject({ url: "/api/brush-up" })).statusCode).toBe(401);
  });
});

describe("Hörverständnis", () => {
  /** DeepL-Attrappe: ein eigener deutscher Satz je Zeile, mit markiertem Wort */
  function translations({ broken = false } = {}) {
    const requests: string[] = [];
    const doFetch = (async (_url: string, init?: RequestInit) => {
      if (broken) return new Response("{}", { status: 456 });
      const { text } = JSON.parse(String(init?.body)) as { text: string[] };
      requests.push(...text);
      return Response.json({ translations: text.map((entry) => ({ text: `Das <w>${WORDS.findIndex((word) => entry.includes(word))}te</w> Tier` })) });
    }) as unknown as typeof fetch;
    const deepl = createDeeplClient({ apiKey: "k", fetch: doFetch, retryDelayMs: 0 });
    return { requests, listening: { audio: true, sentences: createLineTranslator(db).sentences(deepl, userId, "de", "ja") } };
  }
  const withVideo = async (unit = unitId) => {
    await db.update(mediaUnits).set({ jellyfinItemId: "video" }).where(eq(mediaUnits.id, unit)).run();
    await startStudy(db, userId, { mediaUnitId: unit });
  };
  const kinds = (tasks: { kind: string }[]) => tasks.map(({ kind }) => kind).sort();
  const choose = (...types: ExamTaskType[]) => setExamTasks(db, userId, types);

  it("mischt auch die Aufgaben mit Video gleichmäßig dazu", async () => {
    await withVideo();
    await practise(WORDS.slice(0, 12));
    const sentences = {
      saved: async (ids: number[]) => new Map(ids.map((id) => [id, `Satz${id} hat${id} Inhalt${id}`])),
      translate: async () => null,
      others: async () => [],
    };
    const exam = async (audio: boolean) => kinds(await getExam(db, userId, scope(), { audio, sentences }));
    expect(await exam(true)).toEqual(["gap", "gap", "listenSentence", "listenSentence", "listenWord", "listenWord", "meaning", "watchSentence", "watchSentence", "watchWord", "watchWord", "word"]);
    await choose("watchWord", "watchSentence");
    expect(await exam(true)).toEqual([...Array(6).fill("watchSentence"), ...Array(6).fill("watchWord")]);
    expect((await createBackup(db, userId)).version).toBe(4);
    expect(await exam(false)).toEqual([...Array(6).fill("gap"), ...Array(6).fill("meaning")]);
  });

  it("mischt Lesen und Hören, zeigt beim Satz die Übersetzungen und übersetzt jeden nur einmal", async () => {
    await choose("gap", "choice", "listenWord", "listenSentence");
    await withVideo();
    await practise(WORDS.slice(0, 16));
    const { listening, requests } = translations();
    // Die Sätze der Attrappe ähneln sich, deshalb kommen die falschen Antworten aus gespeicherten
    const lines = await db.select().from(subtitles).all();
    const saved = ["Morgen regnet es", "Wir gehen nach Hause", "Seine Mutter kocht gern"];
    await db.insert(lineTranslations).values(saved.map((translation, i) => ({ subtitleId: lines[20 + i].id, surface: "<w>0:1</w>", language: "de", translation }))).run();

    const tasks = await getExam(db, userId, scope(), listening);
    expect(kinds(tasks)).toEqual([...Array(4).fill("gap"), ...Array(4).fill("listenSentence"), ...Array(4).fill("listenWord"), "meaning", "meaning", "word", "word"]);
    for (const { kind, card, options, answer } of tasks) {
      if (kind !== "listenSentence") continue;
      expect(options[answer].text).toBe(`Das ${WORDS.indexOf(card.text)}te Tier`);
      expect(options.filter((_, index) => index !== answer).map(({ text }) => text).sort()).toEqual([...saved].sort());
    }
    expect(requests).toHaveLength(4);

    // Was gespeichert ist, kostet nichts mehr
    await choose("listenSentence");
    expect(kinds(await getExam(db, userId, scope(), listening))).toEqual(Array(16).fill("listenSentence"));
    expect(requests).toHaveLength(16);
    await getExam(db, userId, scope(), listening);
    expect(requests).toHaveLength(16);
  });

  it("übersetzt am Anfang auch andere Sätze, damit vier Antworten zur Wahl stehen", async () => {
    await withVideo();
    await practise(WORDS.slice(0, 8));
    const saved = new Map<number, string>();
    const sentences = {
      saved: async () => saved,
      translate: async ({ subtitleId }: { subtitleId: number }) => `Satz${subtitleId} hat${subtitleId} Inhalt${subtitleId}`,
      others: async () => [],
    };
    await choose("gap", "choice", "listenWord", "listenSentence");
    const tasks = await getExam(db, userId, scope(), { audio: true, sentences });
    const heard = tasks.filter(({ kind }) => kind === "listenSentence");
    expect(heard).toHaveLength(2);
    for (const { options } of heard) expect(new Set(options.map(({ text }) => text)).size).toBe(4);
  });

  it("weicht ohne Ton auf andere Aufgaben aus und übersetzt dann auch nichts", async () => {
    await practise(WORDS.slice(0, 8));
    const { listening, requests } = translations();
    const exam = async (options = listening) => kinds(await getExam(db, userId, scope(), options));
    // Kein Video verknüpft
    await choose("listenWord");
    expect(await exam()).toEqual(Array(8).fill("gap"));
    await choose("listenSentence");
    expect(await exam()).toEqual(Array(8).fill("meaning"));
    await choose("gap", "listenWord", "listenSentence");
    expect(await exam()).toEqual(Array(8).fill("gap"));
    // Videos auf dem Gerät aus
    await withVideo();
    await choose("listenWord");
    expect(await exam({ ...listening, audio: false })).toEqual(Array(8).fill("gap"));
    expect(await exam()).toEqual(Array(8).fill("listenWord"));
    expect(requests).toEqual([]);
  });

  it("kommt ohne Übersetzung aus, wenn das Kontingent aufgebraucht oder DeepL nicht eingerichtet ist", async () => {
    await withVideo();
    await practise(WORDS.slice(0, 6));
    await choose("listenSentence");
    expect(kinds(await getExam(db, userId, scope(), translations({ broken: true }).listening))).toEqual(Array(6).fill("meaning"));
    const none = createLineTranslator(db).sentences(null, userId, "de", "ja");
    expect(kinds(await getExam(db, userId, scope(), { audio: true, sentences: none }))).toEqual(Array(6).fill("meaning"));
  });

  it("nimmt unter den Beispielsätzen einen mit Ton", async () => {
    const other = await importLines(WORDS.slice(0, 5).map((word) => `大きい${word}`), tokenizer, "Mit Video");
    await withVideo(other);
    await practise(WORDS.slice(0, 5));
    await choose("listenWord");
    const tasks = await getExam(db, userId, scope(), { audio: true });
    expect(kinds(tasks)).toEqual(Array(5).fill("listenWord"));
    expect(tasks.every(({ card }) => card.examples[0].mediaUnitId === other)).toBe(true);
  });

  it("stellt keine falsche Antwort, die auch stimmen könnte", () => {
    const pair = (text: string, sentence: string) => ({ text, sentence });
    const right = pair("ありがとう。", "Vielen Dank.");
    expect(isSimilar(right, pair("ありがとう！", "Danke schön."))).toBe(true);
    expect(isSimilar(right, pair("どうも", "Dank, vielen!"))).toBe(true);
    expect(isSimilar(right, pair("猫がいる", "Da ist eine Katze."))).toBe(false);
    const pool = [pair("ありがとう", "Danke"), pair("猫", "Eine Katze."), pair("猫だ", "Die Katze!"), pair("雨", "Es regnet."), pair("山", "Dort drüben steht ein sehr hoher Berg mit Schnee.")];
    expect(pickSentences(right, pool, 2)).toEqual(["Eine Katze.", "Es regnet."]);
  });

  it("steht in der Sicherung, die ältere Versionen dann ablehnen", async () => {
    await choose("gap", "choice");
    expect((await createBackup(db, userId)).version).toBe(1);
    await choose("listenWord");
    const backup = await createBackup(db, userId);
    expect(backup.version).toBe(3);
    await choose("gap");
    await restoreBackup(db, userId, backup, { toolsFor: async () => ({ tokenizer, dictionary }), replace: true, trusted: true });
    expect(await getExamTasks(db, userId)).toEqual(["listenWord"]);
  });
});
