import { beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import {
  jlptWords,
  learningProgress,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  occurrences,
  reviewLogs,
  subtitles,
  users,
  wordForms,
} from "../src/db/schema.js";
import { libraryForImport } from "../src/media/libraries.js";
import { getServerStats } from "../src/stats/server-stats.js";
import { HISTORY_DAYS } from "../src/stats/stats.js";
import { createTestDb } from "./helpers/db.js";

/** 12 Uhr in Berlin */
const now = new Date("2026-12-22T11:00:00Z");
const stats = () => getServerStats(db, { timeZone: "Europe/Berlin", now });

let db: Db;
let marcel: number;
let anna: number;

const addUser = async (username: string) => (await db.insert(users).values({ username }).returning({ id: users.id }).all())[0].id;

async function addWord(baseForm: string, { pos = "NOUN", meaning = true, removed = false, forms = [baseForm] } = {}) {
  const [{ id }] = await db.insert(lemmas).values({ baseForm, pos, removed }).returning({ id: lemmas.id }).all();
  if (meaning) await db.insert(lemmaMeanings).values({ lemmaId: id, language: "eng", meaning: baseForm }).run();
  const rows = await db
    .insert(wordForms)
    .values(forms.map((surface) => ({ lemmaId: id, surface })))
    .returning({ id: wordForms.id })
    .all();
  return { id, forms: rows.map((form) => form.id) };
}

/** Eine Folge, in deren Zeilen je eine der Formen steht */
async function addUnit(title: string, type: string, number: number, formIds: number[] = []) {
  await db.insert(media).values({ title, type, libraryId: await libraryForImport(db, type) }).onConflictDoNothing().run();
  const mediaId = (await db.select().from(media).all()).find((m) => m.title === title)!.id;
  const [unit] = await db.insert(mediaUnits).values({ mediaId, number, type: "episode" }).returning({ id: mediaUnits.id }).all();
  for (const [i, formId] of formIds.entries()) {
    const [line] = await db
      .insert(subtitles)
      .values({ mediaUnitId: unit.id, number: i + 1, startTime: i, endTime: i + 1, text: "…" })
      .returning({ id: subtitles.id })
      .all();
    await db.insert(occurrences).values({ formId, subtitleId: line.id, positionStart: 0, positionEnd: 1 }).run();
  }
}

const addProgress = async (userId: number, target: { lemmaId: number } | { formId: number }, status: string, card: object | null = null) =>
  (await db.insert(learningProgress).values({ userId, ...target, status, card: card as never }).returning({ id: learningProgress.id }).all())[0].id;

beforeEach(async () => {
  db = await createTestDb();
  marcel = await addUser("marcel");
  anna = await addUser("anna");
});

describe("Server-Statistik", () => {
  it("ist auf einem leeren Server null, aber vollständig", async () => {
    const result = await stats();
    expect(result.vocabulary).toEqual({ words: 0, forms: 0, withoutMeaning: 0, learned: 0, learning: 0 });
    expect(result.library).toEqual({ lines: 0, libraries: [] });
    expect(result.jlpt.map((row) => row.level)).toEqual([5, 4, 3, 2, 1]);
    expect(result.learning).toMatchObject({ users: 2, activeLast7Days: 0, activeLast30Days: 0, totalReviews: 0 });
    expect(result.learning.history).toHaveLength(HISTORY_DAYS);
  });

  it("zählt Wörter, Titel und JLPT-Abdeckung, jedes Wort einmal über alle Nutzer und Lernmodi", async () => {
    const eat = await addWord("食べる", { pos: "VERB", forms: ["食べる", "食べた", "食べない"] });
    const cat = await addWord("猫");
    const dog = await addWord("犬");
    const name = await addWord("コナン", { meaning: false });
    const particle = await addWord("は", { pos: "PARTICLE" });
    const laugh = await addWord("ハハ", { removed: true });
    // Nur in einer Liste, in keiner Folge
    await addWord("鳥");
    // 食べない kommt in keiner Folge vor
    await addUnit("Conan", "anime", 1, [eat.forms[0], eat.forms[1], cat.forms[0], cat.forms[0], name.forms[0], particle.forms[0], laugh.forms[0]]);
    await addUnit("Conan", "anime", 2, [dog.forms[0]]);
    await addUnit("Your Name", "movie", 1);
    // runMigrations lädt die echten Listen
    await db.delete(jlptWords).run();
    await db
      .insert(jlptWords)
      .values(
        [
          ["食べる", 5],
          ["猫", 5],
          ["鳥", 5],
          ["犬", 4],
        ].map(([kanji, level], i) => ({ jmdictId: String(i), level: level as number, kanji: kanji as string, kana: "x" })),
      )
      .run();

    // Marcel lernt nach Formen, Anna nach Grundformen
    await addProgress(marcel, { formId: eat.forms[0] }, "known");
    await addProgress(marcel, { formId: eat.forms[1] }, "learning", { state: 1 });
    await addProgress(anna, { lemmaId: eat.id }, "known");
    await addProgress(anna, { lemmaId: cat.id }, "learning", { state: 2, scheduledDays: 5 });
    await addProgress(anna, { lemmaId: dog.id }, "learning");

    const result = await stats();
    expect(result.vocabulary).toEqual({ words: 4, forms: 5, withoutMeaning: 1, learned: 1, learning: 1 });
    expect(result.library).toEqual({
      lines: 8,
      libraries: [
        { id: 1, name: null, type: "anime", titles: 1, episodes: 2, chapters: 0 },
        { id: 3, name: null, type: "movie", titles: 1, episodes: 1, chapters: 0 },
      ],
    });
    expect(result.jlpt.slice(0, 2)).toEqual([
      { level: 5, listTotal: 3, inMedia: 2, learned: 1 },
      { level: 4, listTotal: 1, inMedia: 1, learned: 0 },
    ]);
  });

  it("fasst die Wiederholungen aller Nutzer je Lerntag zusammen", async () => {
    const { id } = await addWord("猫");
    const cards = { [marcel]: await addProgress(marcel, { lemmaId: id }, "learning"), [anna]: await addProgress(anna, { lemmaId: id }, "learning") };
    const review = (userId: number, at: string, rating = 3, state = 2) =>
      db.insert(reviewLogs).values({ userId, progressId: cards[userId], rating, state, reviewedAt: new Date(at), log: {} }).run();
    await review(marcel, "2026-12-22T10:00:00Z", 3, 0);
    await review(marcel, "2026-12-22T10:01:00Z");
    await review(anna, "2026-12-22T10:02:00Z", 1);
    // Der siebte Tag zurück zählt noch zu den letzten 7, der achte nicht mehr
    await review(marcel, "2026-12-16T10:00:00Z");
    await review(anna, "2026-12-15T10:00:00Z");
    await review(anna, "2026-01-05T10:00:00Z");

    const { learning } = await stats();
    expect(learning).toMatchObject({ users: 2, activeLast7Days: 2, activeLast30Days: 2, totalReviews: 6 });
    expect(learning.history.at(-1)).toEqual({ date: "2026-12-22", reviews: 3, newWords: 1, remembered: 2, learners: 2 });
    expect(learning.history.at(-7)).toMatchObject({ date: "2026-12-16", reviews: 1, learners: 1 });

    await db.delete(reviewLogs).run();
    await review(marcel, "2026-12-16T10:00:00Z");
    await review(anna, "2026-12-15T10:00:00Z");
    expect((await stats()).learning).toMatchObject({ activeLast7Days: 1, activeLast30Days: 2 });
  });
});
