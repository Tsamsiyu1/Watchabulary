import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { lemmas, media, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { setProgress } from "../src/users/users.js";
import { LEARNED_AFTER_DAYS } from "../src/vocabulary/learnable.js";
import { getOverallProgress, getProgress } from "../src/vocabulary/progress.js";

const srt = (lines: string[]) =>
  lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");

/** Kennt jedes Wort außer 謎 */
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    baseForm === "謎" ? null : { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] },
};

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let ep1: number;
let ep2: number;
let movie: number;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = (await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all());
  const add = async (lines: string[], title: string, number: number | null) =>
    (
      await importSubtitles(db, tokenizer, dictionary, {
        content: srt(lines),
        media: { title, type: number === null ? "movie" : "anime" },
        unit: { type: number === null ? "movie" : "episode", season: number === null ? null : 1, number },
      })
    ).mediaUnitId;
  ep1 = await add(["猫を見ました。", "犬がいます。"], "Serie", 1); // 猫 見ました 犬 います
  ep2 = await add(["猫が好きです。"], "Serie", 2); // 猫 好き
  movie = await add(["犬と猫。"], "Film", null); // 犬 猫
});

const lemma = async (base: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get())!.id;
const mediaId = async (title: string) => (await db.select().from(media).where(eq(media.title, title)).get())!.id;

describe("Lernfortschritt", () => {
  it("gilt global: ein gelerntes Wort zählt in jeder Folge", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    const byUnit = await getProgress(db, userId, "lemma", "unit");
    expect(byUnit.get(ep1)).toMatchObject({ total: 4, learned: 1, new: 3, percent: 25 });
    expect(byUnit.get(ep2)).toMatchObject({ total: 2, learned: 1, percent: 50 });
    expect(byUnit.get(movie)).toMatchObject({ total: 2, learned: 1, percent: 50 });
  });

  it("zählt Wörter ohne Bedeutung nicht mit", async () => {
    const before = (await getOverallProgress(db, userId, "lemma")).total;
    const { mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["謎と犬。"]),
      media: { title: "Rätsel", type: "movie" },
      unit: { type: "movie" },
    });
    expect((await getProgress(db, userId, "lemma", "unit", mediaUnitId)).get(mediaUnitId)).toMatchObject({ total: 1, new: 1 });
    expect((await getOverallProgress(db, userId, "lemma")).total).toBe(before);
  });

  it("trennt ausgewählt, schon abgefragt und gelernt", async () => {
    await setProgress(db, userId, "lemma", await lemma("犬"), "learning");
    await setProgress(db, userId, "lemma", await lemma("猫"), "learning");
    const scope = { mode: "lemma" as const, dayStart: new Date(0) };
    const first = (await getNextCard(db, userId, scope))!;
    const film = async () => (await getProgress(db, userId, "lemma", "unit")).get(movie)!;
    expect(await film()).toMatchObject({ total: 2, learned: 0, learning: 0, planned: 2, new: 0, percent: 0 });

    // Gut beantwortet, kommt aber schon nach Wochen wieder dran
    let now = new Date();
    const answer = async (rating: (typeof ratings)[keyof typeof ratings]) => {
      const { dueAt } = await answerCard(db, userId, first.progressId, rating, now);
      const days = (new Date(dueAt).getTime() - now.getTime()) / 86_400_000;
      now = new Date(dueAt);
      return days;
    };
    expect(await answer(ratings.easy)).toBeLessThan(LEARNED_AFTER_DAYS);
    expect(await film()).toMatchObject({ learned: 0, learning: 1, planned: 1, percent: 0 });

    // Erst wenn der Abstand Monate beträgt, gilt es als gelernt
    expect(await answer(ratings.easy)).toBeGreaterThan(LEARNED_AFTER_DAYS);
    expect(await film()).toMatchObject({ learned: 1, learning: 0, planned: 1, percent: 50 });

    // Vergessen: wieder am Lernen
    await answer(ratings.again);
    expect(await film()).toMatchObject({ learned: 0, learning: 1 });
  });

  it("führt von Hand markierte und im Trainer gelernte Wörter als eine Stufe", async () => {
    await setProgress(db, userId, "lemma", await lemma("犬"), "learning");
    const card = (await getNextCard(db, userId, { mode: "lemma", dayStart: new Date(0) }))!;
    const { dueAt } = await answerCard(db, userId, card.progressId, ratings.easy);
    await answerCard(db, userId, card.progressId, ratings.easy, new Date(dueAt));
    expect(await setProgress(db, userId, "lemma", await lemma("猫"), "known")).toBe("learned");
    expect((await getProgress(db, userId, "lemma", "unit")).get(movie)).toMatchObject({ total: 2, learned: 2, percent: 100 });

    // Von Hand markieren und zurücknehmen behält den Stand aus dem Trainer
    expect(await setProgress(db, userId, "lemma", await lemma("犬"), "known")).toBe("learned");
    expect(await setProgress(db, userId, "lemma", await lemma("犬"), "learning")).toBe("learned");
  });

  it("rechnet ignorierte Wörter aus dem Prozentwert heraus", async () => {
    await setProgress(db, userId, "lemma", await lemma("犬"), "ignored");
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    expect((await getProgress(db, userId, "lemma", "unit")).get(movie)).toMatchObject({ ignored: 1, learned: 1, percent: 100 });
  });

  it("fasst eine Serie zusammen und zählt jede Vokabel einmal", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    const series = (await getProgress(db, userId, "lemma", "media")).get(await mediaId("Serie"))!;
    expect(series).toMatchObject({ total: 5, learned: 1, percent: 20 });
    expect(await getOverallProgress(db, userId, "lemma")).toMatchObject({ total: 5, learned: 1 });
    expect((await getProgress(db, userId, "lemma", "unit", ep2)).size).toBe(1);
  });

  it("trennt Formen und Grundformen", async () => {
    const form = (await db.select().from(wordForms).where(eq(wordForms.surface, "猫")).get())!;
    await setProgress(db, userId, "form", form.id, "known");
    expect((await getProgress(db, userId, "form", "unit")).get(ep2)!.learned).toBe(1);
    expect((await getProgress(db, userId, "lemma", "unit")).get(ep2)!.learned).toBe(0);
  });
});
