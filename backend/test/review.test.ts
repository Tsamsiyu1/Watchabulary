import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { learningProgress, lemmas, reviewLogs, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { addEpisodeToDeck, answerCard, getNextCard, getReviewCounts, ratings } from "../src/review/review.js";
import { setNewCardsPerDay } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";

const srt = (lines: string[]) =>
  lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");

const dictionary: Dictionary = {
  async lookup(baseForm) {
    const meanings: Record<string, string> = { 食べる: "essen", パン: "Brot", 猫: "Katze", 見る: "sehen" };
    return meanings[baseForm]
      ? { jmdictId: baseForm, reading: null, meanings: [{ language: "ger", text: meanings[baseForm] }] }
      : null;
  },
};

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let episode1: number;
let episode2: number;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const start = new Date("2027-01-04T08:00:00Z");
const dayStart = new Date("2027-01-04T00:00:00Z");
const scope = (extra: Partial<Parameters<typeof getNextCard>[2]> = {}) => ({ mode: "form" as const, dayStart, now: start, ...extra });

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = createDb(":memory:");
  runMigrations(db);
  [{ id: userId }] = db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  episode1 = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["パンを食べました。", "猫を見ました。"]),
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    })
  ).mediaUnitId;
  episode2 = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["猫がいます。"]),
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 2 },
    })
  ).mediaUnitId;
});

const formId = (surface: string) => db.select().from(wordForms).where(eq(wordForms.surface, surface)).get()!.id;

describe("Vokabeltrainer", () => {
  it("nimmt nur Wörter mit Status 'lernen' auf", () => {
    expect(getNextCard(db, userId, scope())).toBeNull();
    setProgress(db, userId, "form", formId("パン"), "learning");
    setProgress(db, userId, "form", formId("猫"), "known");

    const card = getNextCard(db, userId, scope())!;
    expect(card).toMatchObject({ kind: "form", state: "new", text: "パン", meanings: ["Brot"] });
    expect(card.examples[0]).toMatchObject({ text: "パンを食べました。", positionStart: 0, positionEnd: 2, source: "Test · S1E1" });
    expect(Object.keys(card.intervals).sort()).toEqual(["again", "easy", "good", "hard"]);
    expect(getReviewCounts(db, userId, scope())).toMatchObject({ new: 1, learning: 0, review: 0 });
  });

  it("plant mit FSRS: Nochmal kommt gleich wieder, Gut später", () => {
    setProgress(db, userId, "form", formId("パン"), "learning");
    const card = getNextCard(db, userId, scope())!;

    const again = answerCard(db, userId, card.progressId, ratings.again, start);
    expect(again.state).toBe("learning");
    expect(new Date(again.dueAt).getTime() - start.getTime()).toBeLessThanOrEqual(MINUTE);

    // Noch nicht fällig, aber innerhalb der Vorziehzeit von 20 Minuten
    expect(getReviewCounts(db, userId, scope())).toMatchObject({ new: 0, learning: 0 });
    expect(getNextCard(db, userId, scope())?.progressId).toBe(card.progressId);

    const later = new Date(start.getTime() + 2 * MINUTE);
    expect(getReviewCounts(db, userId, scope({ now: later }))).toMatchObject({ learning: 1 });
    answerCard(db, userId, card.progressId, ratings.good, later);
    const good = answerCard(db, userId, card.progressId, ratings.good, new Date(later.getTime() + 15 * MINUTE));
    expect(good.state).toBe("review");
    expect(new Date(good.dueAt).getTime() - later.getTime()).toBeGreaterThan(DAY / 2);

    const row = db.select().from(learningProgress).where(eq(learningProgress.id, card.progressId)).get()!;
    expect(row).toMatchObject({ correctCount: 2, wrongCount: 1 });
    expect(db.select().from(reviewLogs).all().map((log) => log.rating)).toEqual([1, 3, 3]);
  });

  it("begrenzt neue Karten pro Tag", () => {
    setNewCardsPerDay(db, userId, 1);
    addEpisodeToDeck(db, userId, episode1, "form");
    expect(getReviewCounts(db, userId, scope()).new).toBe(1);

    const first = getNextCard(db, userId, scope())!;
    answerCard(db, userId, first.progressId, ratings.easy, start);
    expect(getReviewCounts(db, userId, scope()).new).toBe(0);
    expect(getNextCard(db, userId, scope())).toBeNull();

    // Am nächsten Tag gibt es wieder eine neue Karte
    const tomorrow = { dayStart: new Date(dayStart.getTime() + DAY), now: new Date(start.getTime() + DAY) };
    expect(getReviewCounts(db, userId, scope(tomorrow)).new).toBe(1);
  });

  it("filtert nach Episode und Lernmodus", () => {
    addEpisodeToDeck(db, userId, episode1, "form");
    const ep2 = scope({ mediaUnitId: episode2 });
    expect(getReviewCounts(db, userId, ep2).new).toBe(1);
    expect(getNextCard(db, userId, ep2)).toMatchObject({ text: "猫" });
    // Beispiel aus der gewählten Episode zuerst
    expect(getNextCard(db, userId, ep2)!.examples[0].text).toBe("猫がいます。");

    expect(getNextCard(db, userId, scope({ mode: "lemma" }))).toBeNull();
  });

  it("nimmt eine Episode in Reihenfolge auf und lässt Bekanntes draußen", () => {
    const pan = db.select().from(lemmas).where(eq(lemmas.baseForm, "パン")).get()!;
    setProgress(db, userId, "lemma", pan.id, "known");
    expect(addEpisodeToDeck(db, userId, episode1, "lemma")).toBe(3);
    expect(addEpisodeToDeck(db, userId, episode1, "lemma")).toBe(0);

    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const card = getNextCard(db, userId, scope({ mode: "lemma" }))!;
      order.push(card.text);
      answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    expect(order).toEqual(["食べる", "猫", "見る"]);
  });

  it("lehnt fremde oder nicht aufgenommene Karten ab", () => {
    setProgress(db, userId, "form", formId("パン"), "known");
    const row = db.select().from(learningProgress).get()!;
    expect(() => answerCard(db, userId, row.id, ratings.good)).toThrow(/nicht im Trainer/);
    expect(() => answerCard(db, userId + 1, row.id, ratings.good)).toThrow(/nicht gefunden/);
  });
});
