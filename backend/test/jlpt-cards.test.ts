import { and, eq, ne } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { jlptWords, learningProgress, lemmas, mediaUnits, users, wordForms, type LearningMode } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { addToDeck, answerCard, getNextCard, getOtherScene, getReviewCounts, getUpcomingExample, ratings } from "../src/review/review.js";
import { jlptCards, type JlptChoice } from "../src/study/jlpt-cards.js";
import { startStudy } from "../src/study/studies.js";
import { setNewCardsPerDay } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    baseForm === "魚" ? null : { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] },
};
const now = new Date("2027-01-04T08:00:00Z");
const dayStart = new Date("2027-01-04T00:00:00Z");

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let first: number;
let second: number;

const add = async (title: string, lines: string[]) =>
  (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(lines),
      media: { title, type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    })
  ).mediaUnitId;
const scope = async (level: JlptChoice, mode: LearningMode = "form") => ({ mode, dayStart, now, cards: await jlptCards(db, userId, mode, level) });
const formId = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!.id;
/** Alle neuen Karten einer Stufe der Reihe nach lernen */
const learnAll = async (level: JlptChoice, mode: LearningMode = "form") => {
  const seen: string[] = [];
  for (let card = await getNextCard(db, userId, await scope(level, mode)); card; card = await getNextCard(db, userId, await scope(level, mode))) {
    seen.push(card.text);
    await answerCard(db, userId, card.progressId, ratings.easy, now);
  }
  return seen;
};

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  first = await add("Eins", ["馬を見た。", "猫と魚を見ました。"]);
  second = await add("Zwei", ["犬と猫がいます。"]);
  const level = (word: string, value: number) => ({ jmdictId: word, level: value, kanji: word, kana: word });
  await db.delete(jlptWords).run();
  // 魚 steht auf der Liste, hat aber keine Bedeutung und ist nicht lernbar. 鳥 kommt in keiner Serie vor.
  await db.insert(jlptWords).values([level("猫", 5), level("犬", 5), level("見る", 5), level("魚", 5), level("鳥", 5), level("馬", 4)]).run();
});

describe("JLPT-Modus", () => {
  it("lernt die Wörter einer Stufe aus allen Serien, je Wort eine Form", async () => {
    expect(await getReviewCounts(db, userId, await scope(5))).toMatchObject({ new: 3, newLater: 0 });
    expect(await getReviewCounts(db, userId, await scope(3))).toMatchObject({ new: 0 });
    const seen = await learnAll(5);
    expect(seen).toHaveLength(3);
    expect(seen).toEqual(expect.arrayContaining(["猫", "犬"]));
    expect(seen.filter((text) => text.startsWith("見"))).toHaveLength(1);
    expect(await learnAll("all")).toEqual(["馬"]);
  });

  it("nimmt bei allen Stufen N5 zuerst", async () => {
    expect((await learnAll("all")).at(-1)).toBe("馬");
    expect(await getReviewCounts(db, userId, await scope("all", "lemma"))).toMatchObject({ new: 4 });
    expect((await learnAll("all", "lemma")).sort()).toEqual(["犬", "猫", "見る", "馬"].sort());
  });

  it("lässt den übrigen Trainer in Ruhe, bis ein Wort beantwortet ist", async () => {
    const general = { mode: "form" as const, dayStart, now };
    const card = (await getNextCard(db, userId, await scope(5)))!;
    expect(card.state).toBe("new");
    expect(await getNextCard(db, userId, general)).toBeNull();
    expect(await getReviewCounts(db, userId, general)).toMatchObject({ new: 0, newLater: 0, nextDueAt: null });

    const { dueAt } = await answerCard(db, userId, card.progressId, ratings.again, now);
    const later = { ...general, now: new Date(dueAt) };
    expect((await getNextCard(db, userId, later))?.progressId).toBe(card.progressId);
    expect((await getNextCard(db, userId, { ...(await scope(5)), now: later.now }))?.progressId).toBe(card.progressId);
    // Wiederholtes Öffnen legt nichts doppelt an
    const count = (await db.select().from(learningProgress).all()).length;
    await jlptCards(db, userId, "form", 5);
    expect(await db.select().from(learningProgress).all()).toHaveLength(count);
  });

  it("überspringt bekannte und ignorierte Wörter und achtet auf das Tageslimit", async () => {
    await setProgress(db, userId, "form", await formId("猫"), "known");
    await setProgress(db, userId, "form", await formId("犬"), "ignored");
    // Schon gelernt ist 見る auch über eine andere Form
    await addToDeck(db, userId, { mediaUnitId: first }, "form");
    expect(await getReviewCounts(db, userId, await scope(5))).toMatchObject({ new: 1 });
    expect(await learnAll(5)).toHaveLength(1);

    await setNewCardsPerDay(db, userId, 1);
    expect(await getReviewCounts(db, userId, await scope(4))).toMatchObject({ new: 0, newLater: 1 });
    expect(await getNextCard(db, userId, await scope(4))).toBeNull();
  });

  it("zeigt schon beim ersten Mal eine Stelle mit Video, wenn der Nutzer die Folge lernt", async () => {
    const cat = async () => {
      const cards = await scope(5);
      const { id } = (await db.select().from(learningProgress).where(and(eq(learningProgress.userId, userId), eq(learningProgress.formId, await formId("猫")))).get())!;
      return await getNextCard(db, userId, { ...cards, cards: [id] });
    };
    expect((await cat())!.examples[0].source).toBe("Eins · S1E1");
    await db.update(mediaUnits).set({ jellyfinItemId: "item" }).where(eq(mediaUnits.id, second)).run();
    expect((await cat())!.examples.every((example) => example.jellyfinItemId === null)).toBe(true);
    await startStudy(db, userId, { mediaUnitId: second });
    expect((await cat())!.examples[0]).toMatchObject({ source: "Zwei · S1E1", jellyfinItemId: "item" });

    // Vorausgeladen wird dieselbe Szene, die danach kommt
    const current = (await getNextCard(db, userId, await scope(5)))!;
    const predicted = await getUpcomingExample(db, userId, current.progressId, await scope(5));
    await answerCard(db, userId, current.progressId, ratings.easy, now);
    expect((await getNextCard(db, userId, await scope(5)))!.examples[0]).toEqual(predicted);
  });

  it("zeigt mit allen Videos auch Szenen aus Titeln, die der Nutzer nicht lernt, gelernte zuerst", async () => {
    await db.update(mediaUnits).set({ jellyfinItemId: "item" }).where(eq(mediaUnits.id, second)).run();
    await startStudy(db, userId, { mediaUnitId: first });
    const cards = await scope(5);
    const { id } = (await db.select().from(learningProgress).where(and(eq(learningProgress.userId, userId), eq(learningProgress.formId, await formId("猫")))).get())!;
    const only = { ...cards, cards: [id], allVideos: true };
    // Zwei lernt er nicht, aber nur dort gibt es ein Video
    const card = (await getNextCard(db, userId, only))!;
    expect(card).toMatchObject({ sceneCount: 1, examples: [{ source: "Zwei · S1E1", jellyfinItemId: "item" }, { source: "Eins · S1E1" }] });
    expect((await getNextCard(db, userId, { ...only, allVideos: false }))!.sceneCount).toBe(0);

    await db.update(mediaUnits).set({ jellyfinItemId: "studied" }).where(eq(mediaUnits.id, first)).run();
    const both = (await getNextCard(db, userId, only))!;
    expect(both).toMatchObject({ sceneCount: 2, examples: [{ jellyfinItemId: "studied" }, { jellyfinItemId: "item" }] });
    expect(await getOtherScene(db, userId, id, { allVideos: true }, both.examples[0].subtitleId)).toMatchObject({ jellyfinItemId: "item" });
    expect(await getOtherScene(db, userId, id, {}, both.examples[0].subtitleId)).toBeNull();
  });

  it("findet auch Wörter, die erst in späten Folgen vorkommen, in deren Reihenfolge", async () => {
    for (let number = 2; number <= 24; number++) {
      await importSubtitles(db, tokenizer, dictionary, {
        content: srt([number === 23 ? "鳥だ。" : number === 24 ? "馬と鳥だ。" : "はい。"]),
        media: { title: "Zwei", type: "anime" },
        unit: { type: "episode", season: 1, number },
      });
    }
    await db.delete(jlptWords).where(ne(jlptWords.jmdictId, "鳥")).run();
    const card = (await getNextCard(db, userId, await scope(5)))!;
    expect(card).toMatchObject({ text: "鳥", examples: [{ source: "Zwei · S1E23" }, { source: "Zwei · S1E24" }] });
  });

  it("zeigt entfernte Wörter nicht", async () => {
    await db.update(lemmas).set({ removed: true }).where(eq(lemmas.baseForm, "猫")).run();
    expect(await learnAll(5)).not.toContain("猫");
  });
});
