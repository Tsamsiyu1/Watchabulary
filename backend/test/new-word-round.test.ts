import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createBackup } from "../src/backup/create.js";
import { restoreBackup } from "../src/backup/restore.js";
import type { Db } from "../src/db/index.js";
import { learningProgress, mediaUnits, users, type ExamTaskType } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { TextAnalyzer } from "../src/lib/analyzer.js";
import { EnglishTokenizer } from "../src/lib/english/tokenize.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { getNewWordRound, ROUND_WORDS } from "../src/review/new-word-round.js";
import type { SentenceSource } from "../src/review/sentence-choice.js";
import { startStudy } from "../src/study/studies.js";
import { addToDeck, answerCard, getNextCard, getReviewCounts, ratings, type ReviewScope } from "../src/review/review.js";
import { buildApp } from "../src/server/app.js";
import { getNewWordRounds, setExamTasks, setLanguages, setNewCardsPerDay, setNewWordRounds } from "../src/users/settings.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:${10 + i},000 --> 00:00:${10 + i},900\n${text}\n`).join("\n");
const WORDS = ["猫", "犬", "鳥", "魚", "馬", "牛", "山", "川"];
const dictionary: Dictionary = {
  async lookup(baseForm) {
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: `meaning of ${baseForm}` }, { language: "ger", text: `de ${baseForm}` }] };
  },
};

const now = new Date("2027-01-04T08:00:00Z");
const scope = (extra: Partial<ReviewScope> = {}): ReviewScope => ({ mode: "form", dayStart: new Date("2027-01-04T00:00:00Z"), now, ...extra });

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let unitId: number;

const importLines = async (lines: string[], analyzer: TextAnalyzer = tokenizer, title = "Test") =>
  (await importSubtitles(db, analyzer, dictionary, { content: srt(lines), media: { title, type: "anime" }, unit: { type: "episode", season: 1, number: 1 } })).mediaUnitId;
const wordsOf = (round: { card: { text: string } }[]) => round.map(({ card }) => card.text);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  unitId = await importLines(WORDS.map((word) => `${word}。`));
});

describe("Runde mit neuen Wörtern", () => {
  it("nimmt die nächsten neuen Wörter in der Reihenfolge des Trainers", async () => {
    await addToDeck(db, userId, { mediaUnitId: unitId }, "form");
    const round = await getNewWordRound(db, userId, scope());
    expect(wordsOf(round)).toEqual(WORDS.slice(0, ROUND_WORDS));
    // Die Abstände streuen ein wenig
    expect(round[0].card).toEqual({ ...(await getNextCard(db, userId, scope())), intervals: expect.anything() });

    // Gespeichert wird erst mit der Bewertung, danach rücken die nächsten nach
    for (const { card } of round.slice(0, 2)) await answerCard(db, userId, card.progressId, ratings.hard, now);
    expect(wordsOf(await getNewWordRound(db, userId, scope()))).toEqual(WORDS.slice(2, 2 + ROUND_WORDS));
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ new: WORDS.length - 2, learningSoon: 0 });
  });

  it("stellt schon in der ersten Runde vier Bedeutungen zur Wahl", async () => {
    await addToDeck(db, userId, { mediaUnitId: unitId }, "form");
    for (const { card, tasks } of await getNewWordRound(db, userId, scope())) {
      expect(tasks.map(({ kind }) => kind)).toEqual(["meaning", "gap"]);
      const [{ options, answer }] = tasks;
      expect(new Set(options.map((option) => option.text)).size).toBe(4);
      expect(options[answer].text).toBe(`meaning of ${card.text}`);
    }
  });

  it("richtet sich nach den gewünschten Lernmethoden", async () => {
    await addToDeck(db, userId, { mediaUnitId: unitId }, "form");
    const kinds = async (types: ExamTaskType[], listening = {}) => {
      await setExamTasks(db, userId, types);
      return (await getNewWordRound(db, userId, scope(), listening)).map(({ tasks }) => tasks.map(({ kind }) => kind).join());
    };
    expect(await kinds(["gap"])).toEqual(Array(ROUND_WORDS).fill("gap"));
    expect(await kinds(["choice"])).toEqual(Array(ROUND_WORDS).fill("meaning"));
    // Ohne Ton und Übersetzungen kommt etwas Ähnliches
    expect(await kinds(["listenWord"])).toEqual(Array(ROUND_WORDS).fill("gap"));
    expect(await kinds(["listenSentence"])).toEqual(Array(ROUND_WORDS).fill("meaning"));
    expect(await kinds(["gap", "listenSentence"])).toEqual(Array(ROUND_WORDS).fill("gap"));

    await db.update(mediaUnits).set({ jellyfinItemId: "x" }).run();
    await startStudy(db, userId, { mediaUnitId: unitId });
    const sentences: SentenceSource = {
      saved: async (ids) => new Map(ids.map((id) => [id, `Satz${id} eins${id} zwei${id}`])),
      translate: async () => null,
      others: async () => ["東", "西", "南"].map((text) => ({ text, sentence: `Falsch${text} drei${text}` })),
    };
    const all = await kinds(["gap", "choice", "listenWord", "listenSentence"], { audio: true, sentences });
    expect(all).toEqual(["meaning,listenWord", "listenSentence,gap", "meaning,listenWord"]);
  });

  it("lässt die Auswahl weg, wenn es kein anderes Wort gibt", async () => {
    const single = await importLines(["桜。"], tokenizer, "Andere");
    await addToDeck(db, userId, { mediaUnitId: single }, "form");
    expect(await getNewWordRound(db, userId, scope())).toMatchObject([{ card: { text: "桜" }, tasks: [{ kind: "gap", options: [], answer: -1 }] }]);
  });

  it("hält sich an das Tageslimit und die gewählte Folge", async () => {
    const other = await importLines(["桜。"], tokenizer, "Andere");
    await addToDeck(db, userId, {}, "form");
    expect(wordsOf(await getNewWordRound(db, userId, scope({ mediaUnitId: other })))).toEqual(["桜"]);
    await setNewCardsPerDay(db, userId, 2);
    expect(await getNewWordRound(db, userId, scope())).toHaveLength(2);
    await setNewCardsPerDay(db, userId, 0);
    expect(await getNewWordRound(db, userId, scope())).toEqual([]);
  });

  it("lässt am Ende kein Wort allein übrig", async () => {
    await addToDeck(db, userId, { mediaUnitId: unitId }, "form");
    const sizes: number[] = [];
    for (let round = await getNewWordRound(db, userId, scope()); round.length; round = await getNewWordRound(db, userId, scope())) {
      sizes.push(round.length);
      for (const { card } of round) await answerCard(db, userId, card.progressId, ratings.hard, now);
    }
    expect(sizes).toEqual([3, 3, 2]);
    const more = await importLines(["桜。", "花。", "空。", "海。"], tokenizer, "Andere");
    await addToDeck(db, userId, { mediaUnitId: more }, "form");
    expect(await getNewWordRound(db, userId, scope({ mediaUnitId: more }))).toHaveLength(2);
  });

  it("geht auch nach Grundformen und für Englisch", async () => {
    await addToDeck(db, userId, { mediaUnitId: unitId }, "lemma");
    expect(await getNewWordRound(db, userId, scope({ mode: "lemma" }))).toHaveLength(ROUND_WORDS);

    const english = await importLines(["The cat ate bread.", "A dog drinks water."], await EnglishTokenizer.create(), "English");
    await setLanguages(db, userId, { native: "de", learning: "en" });
    await addToDeck(db, userId, { mediaUnitId: english }, "form");
    const round = await getNewWordRound(db, userId, scope());
    expect(wordsOf(round)).toEqual(["cat", "ate", "bread"]);
    expect(round.every(({ tasks: [{ options }] }) => options.length > 1 && options.every((option) => option.text.startsWith("de ")))).toBe(true);
  });

  it("steht als Einstellung in der Sicherung", async () => {
    expect(await getNewWordRounds(db, userId)).toBe(true);
    await setNewWordRounds(db, userId, false);
    const backup = await createBackup(db, userId);
    await setNewWordRounds(db, userId, true);
    await restoreBackup(db, userId, backup, { toolsFor: async () => ({ tokenizer, dictionary }), replace: true, trusted: true });
    expect(await getNewWordRounds(db, userId)).toBe(false);
  });

  it("läuft über die API, nur mit eigenen Karten", async () => {
    const app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "anna", password: "geheim123" } }));
    const anna = (await db.select().from(users).where(eq(users.username, "anna")).get())!.id;
    await setLanguages(db, anna, { native: "en", learning: "ja" });
    await addToDeck(db, userId, { mediaUnitId: unitId }, "form");
    const load = async () => (await app.inject({ url: "/api/review/new-words", headers: { cookie } })).json();
    expect(await load()).toEqual([]);

    await addToDeck(db, anna, { mediaUnitId: unitId }, "form");
    const round = await load();
    expect(round).toHaveLength(ROUND_WORDS);
    expect(round[0].card.examples[0].furigana).toBeInstanceOf(Array);
    const owner = await db.select({ userId: learningProgress.userId }).from(learningProgress).where(eq(learningProgress.id, round[0].card.progressId)).get();
    expect(owner).toEqual({ userId: anna });
    expect((await app.inject({ url: "/api/review/new-words" })).statusCode).toBe(401);
  });
});
