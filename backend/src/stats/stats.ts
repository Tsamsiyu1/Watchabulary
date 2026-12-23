import { and, eq, isNotNull, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, reviewLogs, type LearningMode } from "../db/schema.js";
import { inLearningLanguage } from "../users/access.js";
import { lemmaOf, stageOf, targetIsLearnable } from "../vocabulary/learnable.js";

/** Der Lerntag beginnt wie im Trainer um 4 Uhr morgens Ortszeit (learningDayStart im Frontend). */
const DAY_START_HOUR = 4;
/** So viele Tage zurück reicht der Verlauf, heute eingeschlossen */
export const HISTORY_DAYS = 90;
/** So viele Tage reicht die Vorschau, heute eingeschlossen */
export const FORECAST_DAYS = 14;

/**
 * Die Datenbank fasst nach Viertelstunden zusammen, die Zuordnung zu Tagen geschieht hier. So stimmen
 * Zeitumstellung und Zeitzone in SQLite und Postgres, denn alle Zeitzonen weichen um ganze Viertelstunden ab.
 */
const SLOT_SECONDS = 15 * 60;

export interface ReviewDay {
  /** Lerntag beim Nutzer, z. B. "2026-12-22" */
  date: string;
  reviews: number;
  /** Davon Wörter, die zum ersten Mal dran waren */
  newWords: number;
  /** Nicht mit „Again“ bewertet */
  remembered: number;
}

export interface ForecastDay {
  date: string;
  /** Lernstufe „Learned“ */
  learned: number;
  /** Lernstufe „Currently learning“ */
  learning: number;
}

export interface LearningStats {
  streak: {
    /** Lerntage in Folge. Heute noch nicht gelernt zu haben, beendet die Serie nicht. */
    current: number;
    longest: number;
    /** Heute schon gelernt */
    today: boolean;
  };
  /** Tage mit mindestens einer Wiederholung */
  daysLearned: number;
  totalReviews: number;
  /** Lückenlos, ältester Tag zuerst, der letzte ist heute */
  history: ReviewDay[];
  /** Lückenlos ab heute. Überfälliges zählt zu heute, neue Wörter sind nicht dabei. */
  forecast: ForecastDay[];
}

/** Gibt zu einem Zeitpunkt den Lerntag in der Zeitzone zurück. Wirft RangeError bei unbekannter Zeitzone. */
export function learningDayIn(timeZone: string): (at: Date) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
  });
  return (at) => {
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return Number(parts.hour) < DAY_START_HOUR ? addDays(date, -1) : date;
  };
}

/** Zeitzone aus einer Anfrage, ohne Angabe die des Servers. Null bei unbekannter Zeitzone. */
export function timeZoneFrom(requested: string | undefined): string | null {
  const timeZone = requested || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    learningDayIn(timeZone);
    return timeZone;
  } catch {
    return null;
  }
}

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** Serien aus den Lerntagen (aufsteigend sortiert, jeder einmal). */
export function streaks(days: string[], today: string): LearningStats["streak"] {
  let longest = 0;
  let run = 0;
  let previous: string | undefined;
  for (const day of days) {
    run = previous !== undefined && addDays(previous, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  const alive = previous === today || previous === addDays(today, -1);
  return { current: alive ? run : 0, longest, today: previous === today };
}

const slotStart = (slot: number) => new Date(slot * SLOT_SECONDS * 1000);

/** Wiederholungen je Lerntag und Nutzer, älteste zuerst. Ohne `userId` von allen. Ein Tag kann mehrmals vorkommen. */
export async function reviewsByDay(db: Db, dayOf: (at: Date) => string, userId?: number): Promise<(ReviewDay & { userId: number })[]> {
  const slot = sql<number>`${reviewLogs.reviewedAt} / ${sql.raw(String(SLOT_SECONDS))}`;
  const rows = await db
    .select({
      slot,
      userId: reviewLogs.userId,
      reviews: sql<number>`count(*)`,
      newWords: sql<number>`count(*) FILTER (WHERE ${reviewLogs.state} = 0)`,
      remembered: sql<number>`count(*) FILTER (WHERE ${reviewLogs.rating} > 1)`,
    })
    .from(reviewLogs)
    .where(userId === undefined ? undefined : eq(reviewLogs.userId, userId))
    .groupBy(slot, reviewLogs.userId)
    .orderBy(slot)
    .all();
  return rows.map(({ slot, ...counts }) => ({ date: dayOf(slotStart(slot)), ...counts }));
}

const emptyDay = (date: string): ReviewDay => ({ date, reviews: 0, newWords: 0, remembered: 0 });

export function sumByDay(rows: ReviewDay[]): Map<string, ReviewDay> {
  const byDay = new Map<string, ReviewDay>();
  for (const row of rows) {
    const day = byDay.get(row.date) ?? emptyDay(row.date);
    day.reviews += row.reviews;
    day.newWords += row.newWords;
    day.remembered += row.remembered;
    byDay.set(row.date, day);
  }
  return byDay;
}

export const totalReviews = (byDay: Map<string, ReviewDay>) => [...byDay.values()].reduce((sum, day) => sum + day.reviews, 0);

/** Die letzten HISTORY_DAYS Tage, lückenlos */
export const historyUntil = (today: string, byDay: Map<string, ReviewDay>): ReviewDay[] =>
  Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const date = addDays(today, i - HISTORY_DAYS + 1);
    return byDay.get(date) ?? emptyDay(date);
  });

/**
 * Statistik eines Nutzers. Serie und Verlauf zählen alle Wiederholungen, auch die aus dem anderen Lernmodus und anderen Lernsprachen.
 * Die Vorschau gilt wie der Trainer nur für den eingestellten und für die Lernsprache.
 */
export async function getLearningStats(
  db: Db,
  userId: number,
  { mode, timeZone, now = new Date() }: { mode: LearningMode; timeZone: string; now?: Date },
): Promise<LearningStats> {
  const dayOf = learningDayIn(timeZone);
  const today = dayOf(now);
  const byDay = sumByDay(await reviewsByDay(db, dayOf, userId));

  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const dueSlot = sql<number>`${learningProgress.nextReviewAt} / ${sql.raw(String(SLOT_SECONDS))}`;
  const stage = stageOf(learningProgress.status, learningProgress.card);
  const due = await db
    .select({ slot: dueSlot, stage, count: sql<number>`count(*)` })
    .from(learningProgress)
    .where(
      and(
        eq(learningProgress.userId, userId),
        eq(learningProgress.status, "learning"),
        isNotNull(learningProgress.card),
        isNotNull(learningProgress.nextReviewAt),
        isNotNull(target),
        targetIsLearnable(mode, target),
        inLearningLanguage(userId, lemmaOf(mode, target)),
      ),
    )
    .groupBy(dueSlot, stage)
    .all();

  const forecast = Array.from({ length: FORECAST_DAYS }, (_, i): ForecastDay => ({ date: addDays(today, i), learned: 0, learning: 0 }));
  const forecastDays = new Map(forecast.map((day) => [day.date, day]));
  for (const row of due) {
    const date = dayOf(slotStart(row.slot));
    const day = date < today ? forecast[0] : forecastDays.get(date);
    if (day) day[row.stage === "learned" ? "learned" : "learning"] += row.count;
  }

  return {
    streak: streaks([...byDay.keys()], today),
    daysLearned: byDay.size,
    totalReviews: totalReviews(byDay),
    history: historyUntil(today, byDay),
    forecast,
  };
}
