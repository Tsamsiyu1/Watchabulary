import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { learningProgress, lemmas, media, reviewLogs, users, wordForms } from "../src/db/schema.js";
import { fillMeanings } from "../src/dictionary/fill-meanings.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { addToDeck, answerCard, getNextCard, getReviewCounts, ratings } from "../src/review/review.js";
import { setNewCardsPerDay } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";

const srt = (lines: string[]) =>
  lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");

const dictionary: Dictionary = {
  // Kennt jedes Wort außer 謎
  async lookup(baseForm) {
    const text = baseForm === "パン" ? "Brot" : `Bedeutung von ${baseForm}`;
    return baseForm === "謎" ? null : { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text }] };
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
    addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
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
    addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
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
    expect(addToDeck(db, userId, { mediaUnitId: episode1 }, "lemma")).toBe(3);
    expect(addToDeck(db, userId, { mediaUnitId: episode1 }, "lemma")).toBe(0);

    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const card = getNextCard(db, userId, scope({ mode: "lemma" }))!;
      order.push(card.text);
      answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    expect(order).toEqual(["食べる", "猫", "見る"]);
  });

  it("nimmt Staffel oder Serie auf, Staffeln und Folgen der Reihe nach", async () => {
    const add = async (text: string, season: number | null, number: number, title = "Test") =>
      importSubtitles(db, tokenizer, dictionary, {
        content: srt([text]),
        media: { title, type: "anime" },
        unit: { type: "episode", season, number },
      });
    // Absichtlich nicht in der richtigen Reihenfolge importiert
    await add("鳥。", 0, 1);
    await add("魚。", 2, 2);
    await add("犬と猫。", 2, 1);
    await add("馬。", null, 9);
    await add("牛。", 1, 1, "Andere");
    const mediaId = db.select().from(media).where(eq(media.title, "Test")).get()!.id;

    expect(addToDeck(db, userId, { mediaId, season: 2 }, "form")).toBe(3);
    const season2 = scope({ mediaId, season: 2 });
    expect(getReviewCounts(db, userId, season2).new).toBe(3);
    expect(getReviewCounts(db, userId, scope({ mediaId, season: 1 })).new).toBe(1); // 猫
    expect(getReviewCounts(db, userId, scope({ mediaId, season: null })).new).toBe(0);

    expect(addToDeck(db, userId, { mediaId }, "form")).toBeGreaterThan(4);
    expect(addToDeck(db, userId, { mediaId }, "form")).toBe(0);
    const order: string[] = [];
    for (let card = getNextCard(db, userId, scope({ mediaId })); card; card = getNextCard(db, userId, scope({ mediaId }))) {
      order.push(card.text);
      answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    // Staffel 1 kommt zuerst, obwohl Staffel 2 früher aufgenommen wurde
    expect(order.slice(0, 3)).toEqual(["パン", "食べました", "猫"]);
    expect(order.slice(-4)).toEqual(["犬", "魚", "鳥", "馬"]);
    expect(order).not.toContain("牛");
  });

  it("bringt neue Wörter in der Reihenfolge der Serie, egal wann sie dazukamen", async () => {
    const add = async (lines: string[], title: string, number: number) =>
      (
        await importSubtitles(db, tokenizer, dictionary, {
          content: srt(lines),
          media: { title, type: "anime" },
          unit: { type: "episode", season: 1, number },
        })
      ).mediaUnitId;
    const studied = async (mode: "form" | "lemma", extra: object = {}) => {
      const seen: string[] = [];
      for (let card = getNextCard(db, userId, scope({ mode, ...extra })); card; card = getNextCard(db, userId, scope({ mode, ...extra }))) {
        seen.push(`${card.text} ${card.examples[0].source}`);
        answerCard(db, userId, card.progressId, ratings.easy, start);
      }
      return seen;
    };
    // "Andere" ist früher importiert, gelernt wird aber zuerst "Neu". 猫 kommt in allen Serien vor.
    await add(["牛と猫と犬。"], "Andere", 1);
    const later = await add(["とても大きな魚と鳥。", "鳥。"], "Neu", 2);
    addToDeck(db, userId, { mediaUnitId: later }, "form");
    const earlier = await add(["馬と猫と大きな鳥。"], "Neu", 1);
    addToDeck(db, userId, { mediaUnitId: earlier }, "form");
    setProgress(db, userId, "form", formId("牛"), "learning");
    addToDeck(db, userId, { mediaUnitId: earlier }, "lemma");

    // Eine einzelne Folge hat ihre eigene Reihenfolge
    expect(getNextCard(db, userId, scope({ mediaUnitId: later }))?.examples[0].source).toBe("Neu · S1E2");
    const order = await studied("form");
    expect(order.slice(0, 4)).toEqual(["馬 Neu · S1E1", "猫 Neu · S1E1", "大きな Neu · S1E1", "鳥 Neu · S1E1"]);
    expect(order).toContain("魚 Neu · S1E2");
    expect(order.at(-1)).toBe("牛 Andere · S1E1");
    expect((await studied("lemma")).slice(0, 2)).toEqual(["馬 Neu · S1E1", "猫 Neu · S1E1"]);
  });

  it("lässt Wörter ohne Bedeutung draußen, bis sie eine bekommen", async () => {
    const { mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["謎と鳥。"]),
      media: { title: "Rätsel", type: "movie" },
      unit: { type: "movie" },
    });
    // Aus der Zeit, als das noch ging
    setProgress(db, userId, "form", formId("謎"), "learning");
    const only = scope({ mediaUnitId });
    expect(getNextCard(db, userId, only)).toBeNull();
    expect(getReviewCounts(db, userId, only).new).toBe(0);
    expect(addToDeck(db, userId, { mediaUnitId }, "form")).toBe(1);
    expect(getNextCard(db, userId, only)?.text).toBe("鳥");
    expect(addToDeck(db, userId, { mediaUnitId }, "lemma")).toBe(1);

    const filled = await fillMeanings(db, { lookup: async (b) => ({ jmdictId: "1", reading: "なぞ", meanings: [{ language: "eng", text: b }] }) });
    expect(filled).toBeGreaterThan(0);
    expect(getReviewCounts(db, userId, only).new).toBe(2);
  });

  it("lehnt fremde oder nicht aufgenommene Karten ab", () => {
    setProgress(db, userId, "form", formId("パン"), "known");
    const row = db.select().from(learningProgress).get()!;
    expect(() => answerCard(db, userId, row.id, ratings.good)).toThrow(/not in the trainer/);
    expect(() => answerCard(db, userId + 1, row.id, ratings.good)).toThrow(/not found/);
  });
});
