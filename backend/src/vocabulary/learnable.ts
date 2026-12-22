import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";

/** Zustand der FSRS-Karte aus der JSON-Spalte: 0 neu, 1 lernen, 2 wiederholen, 3 neu lernen. NULL ohne Karte. */
export const cardStateOf = (card: SQLWrapper): SQL => sql`CAST(${card} ->> 'state' AS integer)`;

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
