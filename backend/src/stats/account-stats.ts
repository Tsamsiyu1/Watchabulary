import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { users, type LearningMode } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import { learningDayStart } from "../reminders/local-time.js";
import { getReviewCounts } from "../review/review.js";
import { getLearningLanguage, getLearningMode } from "../users/settings.js";
import { getKnownWords } from "../vocabulary/progress.js";
import { getLearningStats } from "./stats.js";

/** Aktuelle Zahlen eines Kontos für fremde Programme. Felder nur ergänzen, nicht umbenennen: Andere verlassen sich darauf. */
export interface AccountStats {
  username: string;
  learningLanguage: LearningLanguage;
  learningMode: LearningMode;
  /** Was jetzt im Trainer ansteht, nur in der Lernsprache */
  due: {
    /** new + learning + review, wie in der Kopfzeile der App */
    total: number;
    new: number;
    learning: number;
    review: number;
    /** Früheste Fälligkeit einer begonnenen Karte. Liegt in der Vergangenheit, solange etwas fällig ist. */
    nextDueAt: string | null;
  };
  /** Lerntag ab 4 Uhr, alle Sprachen */
  today: { reviews: number; newWords: number; remembered: number };
  /** Wörter in der Lernsprache, als Grundformen gezählt */
  words: { known: number; learning: number };
  /** Lerntage in Folge, alle Sprachen */
  streak: { current: number; longest: number; learnedToday: boolean };
  /** Seit Beginn, alle Sprachen */
  total: { reviews: number; daysLearned: number };
}

export async function getAccountStats(db: Db, userId: number, { timeZone, now = new Date() }: { timeZone: string; now?: Date }): Promise<AccountStats> {
  const mode = await getLearningMode(db, userId);
  const { username } = (await db.select({ username: users.username }).from(users).where(eq(users.id, userId)).get())!;
  const counts = await getReviewCounts(db, userId, { mode, dayStart: learningDayStart(now, timeZone), now });
  const stats = await getLearningStats(db, userId, { mode, timeZone, now });
  const words = await getKnownWords(db, userId, mode);
  const { reviews, newWords, remembered } = stats.history.at(-1)!;
  return {
    username,
    learningLanguage: await getLearningLanguage(db, userId),
    learningMode: mode,
    due: {
      total: counts.new + counts.learning + counts.review,
      new: counts.new,
      learning: counts.learning,
      review: counts.review,
      nextDueAt: counts.nextDueAt,
    },
    today: { reviews, newWords, remembered },
    words: { known: words.known, learning: words.started },
    streak: { current: stats.streak.current, longest: stats.streak.longest, learnedToday: stats.streak.today },
    total: { reviews: stats.totalReviews, daysLearned: stats.daysLearned },
  };
}
