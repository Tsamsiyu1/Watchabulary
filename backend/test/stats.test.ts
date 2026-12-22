import { beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, reviewLogs, users, wordForms } from "../src/db/schema.js";
import { addDays, FORECAST_DAYS, getLearningStats, HISTORY_DAYS, learningDayIn, streaks } from "../src/stats/stats.js";
import { createTestDb } from "./helpers/db.js";

const timeZone = "Europe/Berlin";
/** 12 Uhr in Berlin */
const now = new Date("2026-12-22T11:00:00Z");

let db: Db;
let userId: number;
let otherId: number;
let lemmaId: number;

const addUser = async (username: string) => (await db.insert(users).values({ username }).returning({ id: users.id }).all())[0].id;

/** Karte im Trainer, je nach Modus zu einer neuen Form oder zu einer neuen Grundform */
async function addCard(options: { due?: string; days?: number; mode?: "form" | "lemma"; user?: number; status?: string } = {}) {
  const { mode = "form", due, days = 5 } = options;
  const n = (await db.select().from(learningProgress).all()).length;
  let target: { formId: number } | { lemmaId: number };
  if (mode === "form") {
    const [form] = await db.insert(wordForms).values({ lemmaId, surface: `Form ${n}` }).returning({ id: wordForms.id }).all();
    target = { formId: form.id };
  } else {
    target = { lemmaId };
  }
  const [row] = await db
    .insert(learningProgress)
    .values({
      userId: options.user ?? userId,
      ...target,
      status: options.status ?? "learning",
      card: due ? { state: 2, scheduledDays: days } : null,
      nextReviewAt: due ? new Date(due) : null,
    })
    .returning({ id: learningProgress.id })
    .all();
  return row.id;
}

const addReview = (progressId: number, at: string, { rating = 3, state = 2, user = userId } = {}) =>
  db.insert(reviewLogs).values({ userId: user, progressId, rating, state, reviewedAt: new Date(at), log: {} }).run();

const stats = (mode: "form" | "lemma" = "form") => getLearningStats(db, userId, { mode, timeZone, now });

beforeEach(async () => {
  db = await createTestDb();
  userId = await addUser("marcel");
  otherId = await addUser("other");
  [{ id: lemmaId }] = await db.insert(lemmas).values({ baseForm: "食べる", pos: "動詞" }).returning({ id: lemmas.id }).all();
  await db.insert(lemmaMeanings).values({ lemmaId, language: "eng", meaning: "to eat" }).run();
});

describe("Lerntag", () => {
  it("beginnt um 4 Uhr Ortszeit, auch über die Zeitumstellung", () => {
    const berlin = learningDayIn(timeZone);
    expect(berlin(new Date("2026-12-22T02:59:59Z"))).toBe("2026-12-21");
    expect(berlin(new Date("2026-12-22T03:00:00Z"))).toBe("2026-12-22");
    // Sommerzeit: 4 Uhr ist 2 Uhr UTC
    expect(berlin(new Date("2026-07-01T01:59:59Z"))).toBe("2026-06-30");
    expect(berlin(new Date("2026-07-01T02:00:00Z"))).toBe("2026-07-01");
    // Kathmandu: UTC+5:45
    expect(learningDayIn("Asia/Kathmandu")(new Date("2026-12-21T22:15:00Z"))).toBe("2026-12-22");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("Serie", () => {
  it("zählt Tage in Folge und bleibt bestehen, solange heute noch offen ist", () => {
    const today = "2026-12-22";
    expect(streaks([], today)).toEqual({ current: 0, longest: 0, today: false });
    expect(streaks(["2026-12-20", "2026-12-21", "2026-12-22"], today)).toEqual({ current: 3, longest: 3, today: true });
    expect(streaks(["2026-12-20", "2026-12-21"], today)).toEqual({ current: 2, longest: 2, today: false });
    expect(streaks(["2026-12-19", "2026-12-20"], today)).toEqual({ current: 0, longest: 2, today: false });
    expect(streaks(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-22"], today)).toEqual({ current: 1, longest: 3, today: true });
  });
});

describe("Statistik", () => {
  it("ist ohne Wiederholungen leer, aber lückenlos", async () => {
    const result = await stats();
    expect(result).toMatchObject({ streak: { current: 0, longest: 0, today: false }, daysLearned: 0, totalReviews: 0 });
    expect(result.history).toHaveLength(HISTORY_DAYS);
    expect(result.history.at(-1)).toEqual({ date: "2026-12-22", reviews: 0, newWords: 0, remembered: 0 });
    expect(result.forecast).toHaveLength(FORECAST_DAYS);
    expect(result.forecast[0]).toEqual({ date: "2026-12-22", learned: 0, learning: 0 });
  });

  it("zählt Wiederholungen je Lerntag, nur die eigenen", async () => {
    const card = await addCard();
    const foreign = await addCard({ user: otherId });
    await addReview(card, "2026-12-22T10:00:00Z", { state: 0, rating: 1 });
    await addReview(card, "2026-12-22T10:20:00Z");
    // 2 Uhr nachts in Berlin zählt zum Vortag
    await addReview(card, "2026-12-22T01:00:00Z");
    await addReview(card, "2026-01-05T10:00:00Z");
    await addReview(foreign, "2026-12-20T10:00:00Z", { user: otherId });

    const result = await stats();
    expect(result.history.slice(-3)).toEqual([
      { date: "2026-12-20", reviews: 0, newWords: 0, remembered: 0 },
      { date: "2026-12-21", reviews: 1, newWords: 0, remembered: 1 },
      { date: "2026-12-22", reviews: 2, newWords: 1, remembered: 1 },
    ]);
    expect(result).toMatchObject({ streak: { current: 2, longest: 2, today: true }, daysLearned: 3, totalReviews: 4 });
  });

  it("zeigt, was wann fällig wird, Überfälliges heute", async () => {
    await addCard({ due: "2026-12-10T10:00:00Z" });
    // 3 Uhr nachts am 23. gehört noch zu heute
    await addCard({ due: "2026-12-23T02:00:00Z" });
    await addCard({ due: "2026-12-24T10:00:00Z" });
    await addCard({ due: "2026-12-24T12:00:00Z", days: 120 });
    await addCard({ due: "2027-02-01T10:00:00Z" });
    // Neu, als gekannt markiert oder von jemand anderem
    await addCard();
    await addCard({ due: "2026-12-24T10:00:00Z", status: "known" });
    await addCard({ due: "2026-12-24T10:00:00Z", user: otherId });
    await addCard({ due: "2026-12-23T10:00:00Z", mode: "lemma" });

    const { forecast } = await stats();
    expect(forecast.slice(0, 3)).toEqual([
      { date: "2026-12-22", learned: 0, learning: 2 },
      { date: "2026-12-23", learned: 0, learning: 0 },
      { date: "2026-12-24", learned: 1, learning: 1 },
    ]);
    expect(forecast.reduce((sum, day) => sum + day.learned + day.learning, 0)).toBe(4);
    expect((await stats("lemma")).forecast[1]).toEqual({ date: "2026-12-23", learned: 0, learning: 1 });
  });
});
