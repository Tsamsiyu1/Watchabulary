import { count, countDistinct, desc, eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { BOOK_UNIT, libraries, media, mediaUnits, subtitles, users } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import type { LibraryRef } from "../media/libraries.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { levelsOf } from "../vocabulary/jlpt.js";
import { lemmaHasMeaning, stageOf } from "../vocabulary/learnable.js";
import { addDays, historyUntil, learningDayIn, reviewsByDay, sumByDay, totalReviews, type ReviewDay } from "./stats.js";

interface LevelCoverage {
  level: number;
  listTotal: number;
  inMedia: number;
  learned: number;
}

/** Zahlen über alle Nutzer für den Adminbereich. Wörter sind Grundformen, gezählt wie unter „Words“. */
export interface ServerStats {
  vocabulary: {
    /** In den Medien, ohne Funktionswörter und vom Admin entfernte */
    words: number;
    /** Verschiedene Formen dieser Wörter */
    forms: number;
    withoutMeaning: number;
    /** Von mindestens einem Nutzer gelernt, egal in welchem Lernmodus */
    learned: number;
    /** Von mindestens einem Nutzer schon abgefragt, aber noch von niemandem gelernt */
    learning: number;
  };
  library: {
    /** Untertitelzeilen */
    lines: number;
    /** Je Bibliothek mit Titeln, die größte zuerst. Filme haben weder Folgen noch Kapitel. */
    libraries: (LibraryRef & { titles: number; episodes: number; chapters: number })[];
  };
  /** `inMedia` wie in der JLPT-Übersicht, `learned` von mindestens einem Nutzer */
  jlpt: LevelCoverage[];
  /** Dasselbe für englische Wörter, 6 = A1 bis 1 = C2 */
  cefr: LevelCoverage[];
  learning: {
    users: number;
    /** Nutzer mit mindestens einer Wiederholung in den letzten Lerntagen, heute eingeschlossen */
    activeLast7Days: number;
    activeLast30Days: number;
    totalReviews: number;
    /** Lückenlos, ältester Tag zuerst, der letzte ist heute */
    history: (ReviewDay & { learners: number })[];
  };
}

const functionWords = sql.join(
  FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
  sql`, `,
);
const stage = stageOf(sql`lp.status`, sql`lp.card`);

/** Alle Wörter in den Medien, mit der Zahl ihrer Formen und dem besten Lernstand aller Nutzer (2 gelernt, 1 abgefragt). */
const wordsInMedia = sql`
  used AS (
    SELECT wf.lemma_id AS id, count(DISTINCT wf.id) AS forms
    FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id
    GROUP BY wf.lemma_id
  ),
  progress AS (
    SELECT coalesce(lp.lemma_id, wf.lemma_id) AS id,
      max(CASE ${stage} WHEN 'learned' THEN 2 WHEN 'learning' THEN 1 ELSE 0 END) AS best
    FROM learning_progress lp LEFT JOIN word_forms wf ON wf.id = lp.form_id
    GROUP BY coalesce(lp.lemma_id, wf.lemma_id)
  ),
  words AS (
    SELECT l.id, l.language, l.pos, used.forms, coalesce(progress.best, 0) AS best
    FROM used JOIN lemmas l ON l.id = used.id LEFT JOIN progress ON progress.id = l.id
    WHERE NOT l.removed
  )`;

export async function getServerStats(db: Db, { timeZone, now = new Date() }: { timeZone: string; now?: Date }): Promise<ServerStats> {
  const [vocabulary] = await db.rows<ServerStats["vocabulary"]>(sql`
    WITH ${wordsInMedia}
    SELECT count(*) AS words,
      CAST(coalesce(sum(words.forms), 0) AS integer) AS forms,
      count(*) FILTER (WHERE NOT ${lemmaHasMeaning(sql`words.id`)}) AS "withoutMeaning",
      count(*) FILTER (WHERE best = 2) AS learned,
      count(*) FILTER (WHERE best = 1) AS learning
    FROM words WHERE words.pos NOT IN (${functionWords})
  `);

  const covered = await db.rows<{ language: LearningLanguage; level: number; inMedia: number; learned: number }>(sql`
    WITH ${wordsInMedia}
    SELECT words.language, lj.level AS level, count(*) AS "inMedia", count(*) FILTER (WHERE best = 2) AS learned
    FROM words JOIN lemma_jlpt lj ON lj.lemma_id = words.id
    WHERE lj.level IS NOT NULL
    GROUP BY words.language, lj.level
  `);
  const lists = await db.rows<{ language: LearningLanguage; level: number; total: number }>(sql`
    SELECT 'ja' AS language, level, count(*) AS total FROM jlpt_words GROUP BY level
    UNION ALL SELECT 'en', level, count(*) FROM cefr_words GROUP BY level
  `);

  const coverage = (language: LearningLanguage): LevelCoverage[] =>
    levelsOf(language).map((level) => {
      const is = (row: { language: LearningLanguage; level: number }) => row.language === language && row.level === level;
      const row = covered.find(is);
      return { level, listTotal: lists.find(is)?.total ?? 0, inMedia: row?.inMedia ?? 0, learned: row?.learned ?? 0 };
    });

  const unitsOf = (type: string) => sql<number>`count(*) FILTER (WHERE ${mediaUnits.type} = ${type})`;
  const inLibraries = await db
    .select({
      id: libraries.id,
      name: libraries.name,
      type: libraries.type,
      titles: countDistinct(media.id),
      episodes: unitsOf("episode"),
      chapters: unitsOf(BOOK_UNIT),
    })
    .from(libraries)
    .innerJoin(media, eq(media.libraryId, libraries.id))
    .leftJoin(mediaUnits, eq(mediaUnits.mediaId, media.id))
    .groupBy(libraries.id)
    .orderBy(desc(countDistinct(media.id)), libraries.id)
    .all();

  const dayOf = learningDayIn(timeZone);
  const today = dayOf(now);
  const reviews = await reviewsByDay(db, dayOf);
  const byDay = sumByDay(reviews);
  const learnersOn = new Map<string, Set<number>>();
  for (const { date, userId } of reviews) learnersOn.set(date, (learnersOn.get(date) ?? new Set()).add(userId));
  const activeLast = (days: number) => {
    const first = addDays(today, 1 - days);
    return new Set(reviews.filter((row) => row.date >= first).map((row) => row.userId)).size;
  };

  return {
    vocabulary,
    library: { lines: (await db.select({ count: count() }).from(subtitles).get())?.count ?? 0, libraries: inLibraries },
    jlpt: coverage("ja"),
    cefr: coverage("en"),
    learning: {
      users: (await db.select({ count: count() }).from(users).get())?.count ?? 0,
      activeLast7Days: activeLast(7),
      activeLast30Days: activeLast(30),
      totalReviews: totalReviews(byDay),
      history: historyUntil(today, byDay).map((day) => ({ ...day, learners: learnersOn.get(day.date)?.size ?? 0 })),
    },
  };
}
