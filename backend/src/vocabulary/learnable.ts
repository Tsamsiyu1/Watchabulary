import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";

/** Zustand der FSRS-Karte aus der JSON-Spalte: 0 neu, 1 lernen, 2 wiederholen, 3 neu lernen. NULL ohne Karte. */
export const cardStateOf = (card: SQLWrapper): SQL => sql`CAST(${card} ->> 'state' AS integer)`;

/**
 * Lernstufen, wie die App sie anzeigt:
 * - "new": noch nicht angefasst
 * - "planned" („In progress“): zum Lernen ausgewählt, aber noch nie abgefragt
 * - "learning" („Currently learning“): schon abgefragt, sitzt aber noch nicht fest
 * - "learned": von Hand so markiert (Status "known", wird nicht abgefragt) oder im Trainer gelernt, die nächste
 *   Abfrage liegt dann mindestens LEARNED_AFTER_DAYS nach der letzten
 * - "ignored": von Hand so eingestuft
 */
export const stages = ["new", "planned", "learning", "learned", "ignored"] as const;
export type Stage = (typeof stages)[number];

/** Ab diesem Abstand zwischen zwei Abfragen gilt ein Wort als gelernt. Eine falsche Antwort setzt es zurück. */
export const LEARNED_AFTER_DAYS = 90;

/** Lernstufe aus Status und Karte eines Eintrags in learning_progress. Ohne Eintrag (NULL) "new". */
export const stageOf = (status: SQLWrapper, card: SQLWrapper): SQL<Stage> => sql<Stage>`CASE
  WHEN ${status} = 'known' THEN 'learned'
  WHEN ${status} = 'ignored' THEN 'ignored'
  WHEN ${status} = 'learning' AND ${card} IS NULL THEN 'planned'
  WHEN ${status} = 'learning' AND ${cardStateOf(card)} = 2 AND CAST(${card} ->> 'scheduledDays' AS real) >= ${sql.raw(String(LEARNED_AFTER_DAYS))} THEN 'learned'
  WHEN ${status} = 'learning' THEN 'learning'
  ELSE 'new' END`;

export const lemmaHasMeaning = (lemmaId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = ${lemmaId})`;

/**
 * Lernbar ist nur, was eine Bedeutung hat (sonst wäre es eine Karte ohne
 * Antwort) und nicht vom Admin entfernt wurde.
 */
export const lemmaIsLearnable = (lemmaId: SQLWrapper): SQL =>
  sql`(${lemmaHasMeaning(lemmaId)} AND EXISTS (SELECT 1 FROM lemmas kept WHERE kept.id = ${lemmaId} AND NOT kept.removed))`;

/** Dasselbe für die ID einer Form oder Grundform, je nach Lernmodus. */
export const targetIsLearnable = (mode: LearningMode, id: SQLWrapper): SQL =>
  mode === "lemma"
    ? lemmaIsLearnable(id)
    : sql`EXISTS (
        SELECT 1 FROM word_forms f JOIN lemmas kept ON kept.id = f.lemma_id AND NOT kept.removed
        JOIN lemma_meanings lm ON lm.lemma_id = f.lemma_id WHERE f.id = ${id}
      )`;

export const isLearnable = async (db: Db, mode: LearningMode, id: number): Promise<boolean> =>
  (await db.rows<{ ok: number }>(sql`SELECT ${targetIsLearnable(mode, sql`${id}`)} AS ok`))[0]?.ok === 1;
