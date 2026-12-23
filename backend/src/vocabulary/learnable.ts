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

/**
 * Versteht der Nutzer das Wort schon? Dafür reicht, dass es im Trainer die Lernschritte hinter sich hat, es muss noch
 * nicht als gelernt gelten.
 */
export const isUnderstood = (status: SQLWrapper, card: SQLWrapper): SQL =>
  sql`(${stageOf(status, card)} = 'learned' OR (${status} = 'learning' AND ${cardStateOf(card)} = 2))`;

export const lemmaHasMeaning = (lemmaId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = ${lemmaId})`;

/** Steht das Wort in einer Liste des Nutzers, die selbst eine Bedeutung angibt? */
const ownListHasMeaning = (lemmaId: SQLWrapper, userId: number): SQL =>
  sql`EXISTS (
    SELECT 1 FROM vocabulary_list_words lw JOIN vocabulary_lists vl ON vl.id = lw.list_id
    WHERE lw.lemma_id = ${lemmaId} AND vl.user_id = ${userId} AND lw.meanings IS NOT NULL
  )`;

/**
 * Lernbar ist nur, was eine Bedeutung hat (sonst wäre es eine Karte ohne
 * Antwort) und nicht vom Admin entfernt wurde. Mit `userId` zählen auch
 * Bedeutungen aus den Vokabellisten dieses Nutzers.
 */
export const lemmaIsLearnable = (lemmaId: SQLWrapper, userId?: number): SQL =>
  sql`((${lemmaHasMeaning(lemmaId)}${userId === undefined ? sql`` : sql` OR ${ownListHasMeaning(lemmaId, userId)}`}) AND EXISTS (SELECT 1 FROM lemmas kept WHERE kept.id = ${lemmaId} AND NOT kept.removed))`;

/** Grundform zur ID einer Form oder Grundform, je nach Lernmodus. */
export const lemmaOf = (mode: LearningMode, id: SQLWrapper): SQL =>
  mode === "lemma" ? sql`${id}` : sql`(SELECT own.lemma_id FROM word_forms own WHERE own.id = ${id})`;

/** Wie lemmaIsLearnable für die ID einer Form oder Grundform, je nach Lernmodus. */
export const targetIsLearnable = (mode: LearningMode, id: SQLWrapper, userId?: number): SQL =>
  mode === "lemma"
    ? lemmaIsLearnable(id, userId)
    : sql`EXISTS (SELECT 1 FROM word_forms f WHERE f.id = ${id} AND ${lemmaIsLearnable(sql`f.lemma_id`, userId)})`;

export const isLearnable = async (db: Db, mode: LearningMode, id: number, userId?: number): Promise<boolean> =>
  (await db.rows<{ ok: number }>(sql`SELECT ${targetIsLearnable(mode, sql`${id}`, userId)} AS ok`))[0]?.ok === 1;
