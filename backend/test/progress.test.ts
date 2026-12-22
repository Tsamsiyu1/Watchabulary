import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { lemmas, media, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { setProgress } from "../src/users/users.js";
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
  db = createDb(":memory:");
  runMigrations(db);
  [{ id: userId }] = db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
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

const lemma = (base: string) => db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get()!.id;
const mediaId = (title: string) => db.select().from(media).where(eq(media.title, title)).get()!.id;

describe("Lernfortschritt", () => {
  it("gilt global: ein gelerntes Wort zählt in jeder Folge", () => {
    setProgress(db, userId, "lemma", lemma("猫"), "known");
    const byUnit = getProgress(db, userId, "lemma", "unit");
    expect(byUnit.get(ep1)).toMatchObject({ total: 4, known: 1, learned: 1, new: 3, percent: 25 });
    expect(byUnit.get(ep2)).toMatchObject({ total: 2, known: 1, percent: 50 });
    expect(byUnit.get(movie)).toMatchObject({ total: 2, known: 1, percent: 50 });
  });

  it("zählt Wörter ohne Bedeutung nicht mit", async () => {
    const before = getOverallProgress(db, userId, "lemma").total;
    const { mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["謎と犬。"]),
      media: { title: "Rätsel", type: "movie" },
      unit: { type: "movie" },
    });
    expect(getProgress(db, userId, "lemma", "unit", mediaUnitId).get(mediaUnitId)).toMatchObject({ total: 1, new: 1 });
    expect(getOverallProgress(db, userId, "lemma").total).toBe(before);
  });

  it("zählt im Trainer bestandene Karten als gelernt, offene als in Arbeit", () => {
    setProgress(db, userId, "lemma", lemma("犬"), "learning");
    setProgress(db, userId, "lemma", lemma("猫"), "learning");
    const scope = { mode: "lemma" as const, dayStart: new Date(0) };
    const first = getNextCard(db, userId, scope)!;
    answerCard(db, userId, first.progressId, ratings.easy);

    const film = getProgress(db, userId, "lemma", "unit").get(movie)!;
    expect(film).toMatchObject({ total: 2, mastered: 1, learning: 1, learned: 1, percent: 50 });
  });

  it("rechnet ignorierte Wörter aus dem Prozentwert heraus", () => {
    setProgress(db, userId, "lemma", lemma("犬"), "ignored");
    setProgress(db, userId, "lemma", lemma("猫"), "known");
    expect(getProgress(db, userId, "lemma", "unit").get(movie)).toMatchObject({ ignored: 1, known: 1, percent: 100 });
  });

  it("fasst eine Serie zusammen und zählt jede Vokabel einmal", () => {
    setProgress(db, userId, "lemma", lemma("猫"), "known");
    const series = getProgress(db, userId, "lemma", "media").get(mediaId("Serie"))!;
    expect(series).toMatchObject({ total: 5, known: 1, percent: 20 });
    expect(getOverallProgress(db, userId, "lemma")).toMatchObject({ total: 5, known: 1 });
    expect(getProgress(db, userId, "lemma", "unit", ep2).size).toBe(1);
  });

  it("trennt Formen und Grundformen", () => {
    const form = db.select().from(wordForms).where(eq(wordForms.surface, "猫")).get()!;
    setProgress(db, userId, "form", form.id, "known");
    expect(getProgress(db, userId, "form", "unit").get(ep2)!.known).toBe(1);
    expect(getProgress(db, userId, "lemma", "unit").get(ep2)!.known).toBe(0);
  });
});
