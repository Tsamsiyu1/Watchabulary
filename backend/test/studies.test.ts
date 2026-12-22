import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, studies, users, wordForms } from "../src/db/schema.js";
import { importSubtitles, replaceSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { deleteMediaUnit } from "../src/media/media.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { listStudies, startStudy, stopStudy, studyingMedia, studyingUnit, syncStudies } from "../src/study/studies.js";
import { setLearningMode } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { setWordsRemoved } from "../src/vocabulary/words.js";
import { createTestDb } from "./helpers/db.js";

const srt = (text: string) => `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`;
const dictionary: Dictionary = {
  async lookup(baseForm) {
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] };
  },
};

let tokenizer: Tokenizer;
let db: Db;
let anna: number;
let ben: number;
let mediaId: number;
let first: number;

const add = async (season: number, number: number, text: string, replace = false) =>
  await importSubtitles(db, tokenizer, dictionary, {
    content: srt(text),
    media: { title: "Test", type: "anime" },
    unit: { type: "episode", season, number },
    replace,
  });
const inTrainer = async (userId: number) =>
  (
    await db
      .select({ text: wordForms.surface })
      .from(learningProgress)
      .innerJoin(wordForms, eq(learningProgress.formId, wordForms.id))
      .where(and(eq(learningProgress.userId, userId), eq(learningProgress.status, "learning")))
      .all()
  )
    .map((row) => row.text)
    .sort();
const form = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  [{ id: anna }, { id: ben }] = await db.insert(users).values([{ username: "anna" }, { username: "ben" }]).returning({ id: users.id }).all();
  ({ mediaId, mediaUnitId: first } = await add(1, 1, "猫"));
});

describe("Lernen von Serien, Staffeln und Folgen", () => {
  it("nimmt neue Folgen einer Serie von selbst auf, nur für die Nutzer, die sie lernen", async () => {
    expect(await startStudy(db, anna, { mediaId })).toBe(1);
    await add(1, 2, "犬");
    await add(2, 1, "鳥");
    expect(await inTrainer(anna)).toEqual(["犬", "猫", "鳥"].sort());
    expect(await inTrainer(ben)).toEqual([]);
  });

  it("nimmt bei einer Staffel nur deren neue Folgen auf und bei einer Folge keine", async () => {
    await startStudy(db, anna, { mediaId, season: 1 });
    await startStudy(db, ben, { mediaUnitId: first });
    await add(1, 2, "犬");
    await add(2, 1, "鳥");
    expect(await inTrainer(anna)).toEqual(["犬", "猫"].sort());
    expect(await inTrainer(ben)).toEqual(["猫"]);
  });

  it("lässt Engeres im Weiteren aufgehen", async () => {
    await startStudy(db, anna, { mediaUnitId: first });
    await startStudy(db, anna, { mediaUnitId: first });
    expect(studyingMedia(await listStudies(db, anna), mediaId)).toBe("some");
    await startStudy(db, anna, { mediaId, season: 1 });
    expect((await listStudies(db, anna)).map((s) => s.kind)).toEqual(["season"]);
    await startStudy(db, anna, { mediaId });
    await startStudy(db, anna, { mediaId, season: 1 });
    const list = await listStudies(db, anna);
    expect(list.map((s) => s.kind)).toEqual(["series"]);
    expect(studyingUnit(list, { id: first, mediaId, season: 1 })).toBe("series");
    expect(studyingMedia(list, mediaId)).toBe("all");
  });

  it("nimmt beim Beenden nur unberührte Wörter wieder heraus", async () => {
    const second = (await add(1, 2, "犬と猫と鳥と魚")).mediaUnitId;
    await startStudy(db, anna, { mediaUnitId: first });
    await startStudy(db, anna, { mediaUnitId: second });
    expect(await inTrainer(anna)).toEqual(["犬", "猫", "鳥", "魚"].sort());
    // 犬 von Hand gewählt, die erste neue Karte (猫) angefangen, 魚 schon bekannt
    await setProgress(db, anna, "form", (await form("犬")).id, "learning");
    await setProgress(db, anna, "form", (await form("魚")).id, "known");
    const card = (await getNextCard(db, anna, { mode: "form", dayStart: new Date(0) }))!;
    expect(card.text).toBe("猫");

    // 猫 gehört noch zur ersten Folge
    await stopStudy(db, anna, { mediaUnitId: second });
    expect(await inTrainer(anna)).toEqual(["犬", "猫"].sort());
    await answerCard(db, anna, card.progressId, ratings.good);
    await stopStudy(db, anna, { mediaUnitId: first });
    expect(await inTrainer(anna)).toEqual(["犬", "猫"].sort());
    await stopStudy(db, anna, { mediaId });
    expect(await db.select().from(learningProgress).where(eq(learningProgress.status, "known")).all()).toHaveLength(1);
  });

  it("behält eine Folge beim Ersetzen und nimmt neue Untertitel auf", async () => {
    await startStudy(db, anna, { mediaUnitId: first });
    const again = (await add(1, 1, "犬", true)).mediaUnitId;
    expect(await inTrainer(anna)).toContain("犬");
    expect(await listStudies(db, anna)).toMatchObject([{ kind: "episode", mediaUnitId: again }]);
    await replaceSubtitles(db, tokenizer, dictionary, again, srt("鳥"));
    expect(await inTrainer(anna)).toContain("鳥");
    await deleteMediaUnit(db, again);
    expect(await db.select().from(studies).all()).toEqual([]);
  });

  it("holt nach, was erst später lernbar wird, auch im anderen Lernmodus", async () => {
    await add(1, 2, "犬");
    const dog = (await form("犬")).lemmaId;
    await setWordsRemoved(db, [dog], true);
    await startStudy(db, anna, { mediaId });
    expect(await inTrainer(anna)).toEqual(["猫"]);
    await setWordsRemoved(db, [dog], false);
    await syncStudies(db, { lemmaIds: [dog] });
    expect(await inTrainer(anna)).toEqual(["犬", "猫"].sort());

    await setLearningMode(db, anna, "lemma");
    await syncStudies(db, { userId: anna });
    const cards = await db.select().from(learningProgress).where(eq(learningProgress.userId, anna)).all();
    expect(cards.filter((card) => card.lemmaId !== null)).toHaveLength(2);
    // Beenden räumt beide Lernmodi auf
    await stopStudy(db, anna, { mediaId });
    expect(await db.select().from(learningProgress).all()).toEqual([]);
  });
});
