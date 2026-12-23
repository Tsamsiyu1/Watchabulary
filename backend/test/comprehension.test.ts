import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmas, media, users, wordForms, type LearningMode } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, getReviewCounts, ratings } from "../src/review/review.js";
import { preparationCards } from "../src/study/preparation-cards.js";
import { setNewCardsPerDay } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { getComprehension, PREPARATION_WORDS } from "../src/vocabulary/comprehension.js";
import { getUpNext } from "../src/vocabulary/up-next.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");
/** 謎 hat keine Bedeutung, 田中 ist ein Name */
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    baseForm === "謎"
      ? null
      : { jmdictId: baseForm === "田中" ? "name:1" : baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] },
};
const now = new Date("2027-01-04T08:00:00Z");
const dayStart = new Date("2027-01-04T00:00:00Z");

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let unit: number;

const add = async (number: number, lines: string[]) =>
  (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(lines),
      media: { title: "Serie", type: "anime" },
      unit: { type: "episode", season: 1, number },
    })
  ).mediaUnitId;
const lemma = async (base: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get())!.id;
const form = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!.id;
const comprehension = (mode: LearningMode = "form") => getComprehension(db, userId, mode, unit);
const texts = async (mode: LearningMode = "form") => (await comprehension(mode)).words.map((word) => word.text);
const scope = async (mode: LearningMode = "form") => ({
  mode,
  dayStart,
  now,
  mediaUnitId: unit,
  cards: await preparationCards(db, userId, mode, unit),
  cardsInOrder: true,
});

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  // Gezählt: 犬 1, 猫 3, 食べる 2 (食べます, 食べました), 魚 1. Nicht: は, が, を, と, 田中, 謎
  unit = await add(1, ["犬と猫が食べます。", "猫は魚を食べました。", "田中と謎と猫。"]);
  // 魚 fällt sonst öfter als 犬
  await add(2, ["魚と魚。"]);
});

describe("Verständnis einer Folge", () => {
  it("zählt jedes Vorkommen, ohne Partikel, Namen und Wörter ohne Bedeutung", async () => {
    expect(await comprehension()).toMatchObject({ total: 7, understood: 0, percent: 0, percentWithWords: 100 });
    await setProgress(db, userId, "form", await form("猫"), "known");
    expect(await comprehension()).toMatchObject({ total: 7, understood: 3, percent: 42 });
    // Der andere Lernmodus hat seinen eigenen Lernstand
    expect(await comprehension("lemma")).toMatchObject({ understood: 0 });
    await setProgress(db, userId, "lemma", await lemma("食べる"), "known");
    expect(await comprehension("lemma")).toMatchObject({ understood: 2 });
  });

  it("schlägt die häufigsten Wörter vor, bei Gleichstand das insgesamt häufigere", async () => {
    expect(await texts("lemma")).toEqual(["猫", "食べる", "魚", "犬"]);
    expect((await comprehension("lemma")).words.map((word) => word.occurrenceCount)).toEqual([3, 2, 1, 1]);
    expect((await comprehension()).words[0]).toMatchObject({ kind: "form", id: await form("猫"), meanings: ["猫"], stage: "new" });
  });

  it("nimmt je Wort eine Form, am liebsten die schon ausgewählte, und versteht mit einer alle", async () => {
    expect((await texts()).filter((text) => text.startsWith("食べ"))).toHaveLength(1);
    await setProgress(db, userId, "form", await form("食べました"), "learning");
    expect(await texts()).toContain("食べました");
    expect(await texts()).not.toContain("食べます");
    await setProgress(db, userId, "form", await form("食べました"), "known");
    expect(await comprehension()).toMatchObject({ understood: 2 });
  });

  it("lässt ignorierte Wörter außen vor", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "ignored");
    expect(await comprehension("lemma")).toMatchObject({ total: 4, understood: 0 });
    expect(await texts("lemma")).not.toContain("猫");
  });

  it("schlägt höchstens 20 Wörter vor und kommt mit einer leeren Folge zurecht", async () => {
    unit = await add(3, ["犬猫鳥魚馬牛", "山と川と海と空と森と花と木と石と火と水と土と雨と雪と風と月と星と朝と夜"]);
    const { words, percentWithWords } = await comprehension("lemma");
    expect(words).toHaveLength(PREPARATION_WORDS);
    expect(percentWithWords).toBeLessThan(100);
    unit = await add(4, ["謎。"]);
    expect(await comprehension()).toEqual({ total: 0, understood: 0, percent: 0, percentWithWords: 0, words: [] });
    expect(await getNextCard(db, userId, await scope())).toBeNull();
  });
});

describe("Was als Nächstes?", () => {
  const addMovie = (title: string, lines: string[]) =>
    importSubtitles(db, tokenizer, dictionary, { content: srt(lines), media: { title, type: "movie" }, unit: { type: "movie" } });

  it("rechnet jede Folge wie die Folgenseite", async () => {
    await setProgress(db, userId, "form", await form("猫"), "known");
    await setProgress(db, userId, "form", await form("食べました"), "known");
    await setProgress(db, userId, "form", await form("食べます"), "ignored");
    await setProgress(db, userId, "form", await form("魚"), "learning");
    await setProgress(db, userId, "lemma", await lemma("猫"), "ignored");
    await setProgress(db, userId, "lemma", await lemma("魚"), "known");
    for (const mode of ["form", "lemma"] as const) {
      const [{ units }] = await getUpNext(db, userId, mode);
      expect(units).toHaveLength(2);
      for (const { id, total, understood, percent } of units) {
        const { words: _words, percentWithWords: _with, ...single } = await getComprehension(db, userId, mode, id);
        expect({ total, understood, percent }, mode).toEqual(single);
      }
    }
  });

  it("stellt das Verständlichste nach vorn und lässt Titel ohne lernbare Wörter weg", async () => {
    await addMovie("Katzen", ["猫と猫と犬。"]);
    await addMovie("Rätsel", ["謎。"]);
    await setProgress(db, userId, "form", await form("猫"), "known");
    const ranked = await getUpNext(db, userId, "form");
    // Serie: 3 von 9 Wörtern, beide Folgen zusammen
    expect(ranked).toMatchObject([
      { title: "Katzen", total: 3, understood: 2, percent: 66 },
      { title: "Serie", total: 9, understood: 3, percent: 33, units: [{ number: 1, percent: 42 }, { number: 2, percent: 0 }] },
    ]);
  });

  it("zeigt nur Titel in der Lernsprache", async () => {
    await addMovie("Katzen", ["猫。"]);
    await db.update(media).set({ language: "en" }).where(eq(media.title, "Katzen")).run();
    expect((await getUpNext(db, userId, "form")).map((entry) => entry.title)).toEqual(["Serie"]);
  });
});

describe("Vorbereitung im Trainer", () => {
  it("fragt das wichtigste Wort zuerst ab, bis alles verstanden ist", async () => {
    expect(await getReviewCounts(db, userId, await scope("lemma"))).toMatchObject({ new: 4 });
    const seen: string[] = [];
    for (let card = await getNextCard(db, userId, await scope("lemma")); card; card = await getNextCard(db, userId, await scope("lemma"))) {
      seen.push(card.text);
      await answerCard(db, userId, card.progressId, ratings.easy, now);
    }
    expect(seen).toEqual(["猫", "食べる", "魚", "犬"]);
    expect(await comprehension("lemma")).toMatchObject({ percent: 100, words: [] });
  });

  it("versteht ein Wort erst nach den Lernschritten und nach „Again“ nicht mehr", async () => {
    const card = (await getNextCard(db, userId, await scope("lemma")))!;
    let at = now;
    const answer = async (rating: (typeof ratings)[keyof typeof ratings]) => {
      at = new Date((await answerCard(db, userId, card.progressId, rating, at)).dueAt);
      return (await comprehension("lemma")).understood;
    };
    expect(await answer(ratings.again)).toBe(0);
    expect(await answer(ratings.good)).toBe(0);
    expect((await comprehension("lemma")).words[0]).toMatchObject({ text: "猫", stage: "learning" });
    expect(await answer(ratings.good)).toBe(3);
    expect(await answer(ratings.again)).toBe(0);
  });

  it("achtet auf das Tageslimit und lässt den übrigen Trainer in Ruhe", async () => {
    await setNewCardsPerDay(db, userId, 1);
    expect(await getReviewCounts(db, userId, await scope())).toMatchObject({ new: 1, newLater: 3 });
    expect(await getNextCard(db, userId, { mode: "form", dayStart, now })).toBeNull();
    // Wiederholtes Öffnen legt nichts doppelt an
    await scope();
    expect(await db.select().from(learningProgress).all()).toHaveLength(4);
  });
});
