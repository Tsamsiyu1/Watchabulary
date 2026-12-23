import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { isUnderstood, lemmaIsLearnable, lemmaOf } from "../vocabulary/learnable.js";

/** So viele Sätze werden höchstens verglichen. Häufige Wörter kommen in Zehntausenden vor, alle zu prüfen dauert zu lange. */
const SENTENCES_COMPARED = 1000;

/** Höchstens SENTENCES_COMPARED davon, gleichmäßig über die Liste verteilt und immer dieselben */
function sample<T>(list: T[]): T[] {
  const step = Math.ceil(list.length / SENTENCES_COMPARED);
  return step > 1 ? list.filter((_, index) => index % step === 0) : list;
}

/**
 * Wie viele andere Wörter der Nutzer in diesen Sätzen noch nicht versteht, je Untertitelzeile. Verstanden heißt
 * dasselbe wie in vocabulary/comprehension.ts: Im Formen-Modus reicht eine Form des Wortes, und Funktionswörter,
 * Eigennamen, ignorierte Wörter und solche ohne Bedeutung zählen nicht mit.
 */
async function countNewWords(db: Db, userId: number, mode: LearningMode, target: number, subtitleIds: number[]): Promise<Map<number, number>> {
  const list = (values: readonly (string | number)[]) => sql.join(values.map((value) => sql`${value}`), sql`, `);
  const progressOf = mode === "form"
    ? sql`FROM word_forms known JOIN learning_progress lp ON lp.form_id = known.id WHERE known.lemma_id = l.id`
    : sql`FROM learning_progress lp WHERE lp.lemma_id = l.id`;
  const rows = await db.rows<{ subtitleId: number; count: number }>(sql`
    SELECT o.subtitle_id AS "subtitleId", count(DISTINCT l.id) AS count
    FROM occurrences o
    JOIN word_forms wf ON wf.id = o.form_id
    JOIN lemmas l ON l.id = wf.lemma_id
    WHERE o.subtitle_id IN (${list(subtitleIds)})
      AND l.id <> ${lemmaOf(mode, sql`${target}`)}
      AND l.pos NOT IN (${list(FUNCTION_WORD_POS)})
      AND coalesce(l.jmdict_id, '') NOT LIKE 'name:%'
      AND NOT EXISTS (SELECT 1 ${progressOf} AND lp.user_id = ${userId} AND ${isUnderstood(sql`lp.status`, sql`lp.card`)})
      AND NOT EXISTS (
        SELECT 1 FROM learning_progress lp
        WHERE lp.user_id = ${userId} AND lp.status = 'ignored' AND ${mode === "form" ? sql`lp.form_id = wf.id` : sql`lp.lemma_id = l.id`}
      )
      AND ${lemmaIsLearnable(sql`l.id`)}
    GROUP BY o.subtitle_id
  `);
  return new Map(rows.map((row) => [row.subtitleId, row.count]));
}

/**
 * Die leichtesten dieser Sätze, in unveränderter Reihenfolge.
 * - understood: Sätze, in denen der Nutzer außer dem gelernten Wort alles versteht
 * - easiest: die mit den wenigsten neuen Wörtern, mindestens `atLeast` (falls es so viele gibt)
 */
export async function easiestSentences<T extends { example: { subtitleId: number } }>(
  db: Db,
  userId: number,
  { mode, target, atLeast }: { mode: LearningMode; target: number; atLeast: number },
  places: T[],
): Promise<{ understood: T[]; easiest: T[] }> {
  if (places.length < 2) return { understood: [], easiest: places };
  const compared = sample(places);
  const counts = await countNewWords(db, userId, mode, target, compared.map((place) => place.example.subtitleId));
  const newWords = (place: T) => counts.get(place.example.subtitleId) ?? 0;
  const limit = compared.map(newWords).sort((a, b) => a - b)[Math.min(atLeast, compared.length) - 1];
  return { understood: compared.filter((place) => newWords(place) === 0), easiest: compared.filter((place) => newWords(place) <= limit) };
}
