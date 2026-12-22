import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";

export const lemmaHasMeaning = (lemmaId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = ${lemmaId})`;

/**
 * Lernbar ist nur, was eine Bedeutung hat (sonst wäre es eine Karte ohne
 * Antwort) und nicht vom Admin entfernt wurde.
 */
export const lemmaIsLearnable = (lemmaId: SQLWrapper): SQL =>
  sql`(${lemmaHasMeaning(lemmaId)} AND EXISTS (SELECT 1 FROM lemmas kept WHERE kept.id = ${lemmaId} AND kept.removed = 0))`;

/** Dasselbe für die ID einer Form oder Grundform, je nach Lernmodus. */
export const targetIsLearnable = (mode: LearningMode, id: SQLWrapper): SQL =>
  mode === "lemma"
    ? lemmaIsLearnable(id)
    : sql`EXISTS (
        SELECT 1 FROM word_forms f JOIN lemmas kept ON kept.id = f.lemma_id AND kept.removed = 0
        JOIN lemma_meanings lm ON lm.lemma_id = f.lemma_id WHERE f.id = ${id}
      )`;

export const isLearnable = (db: Db, mode: LearningMode, id: number): boolean =>
  db.get<{ ok: number }>(sql`SELECT ${targetIsLearnable(mode, sql`${id}`)} AS ok`)?.ok === 1;
