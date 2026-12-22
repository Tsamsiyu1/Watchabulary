import { and, asc, eq, gte, lte } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { occurrences, subtitles, wordForms, type LearningMode } from "../db/schema.js";

export interface Occurrence {
  subtitleId: number;
  /** Millisekunden */
  startTime: number;
  endTime: number;
  text: string;
  surface: string;
  /** UTF-16-Offsets der Form in `text` */
  positionStart: number;
  positionEnd: number;
}

/**
 * Alle Stellen einer Vokabel in einer Episode, chronologisch.
 * `kind` "form" → id ist eine word_forms.id, "lemma" → lemmas.id.
 */
export async function getOccurrences(
  db: Db,
  mediaUnitId: number,
  kind: LearningMode,
  id: number,
): Promise<Occurrence[]> {
  return await db
    .select({
      subtitleId: subtitles.id,
      startTime: subtitles.startTime,
      endTime: subtitles.endTime,
      text: subtitles.text,
      surface: wordForms.surface,
      positionStart: occurrences.positionStart,
      positionEnd: occurrences.positionEnd,
    })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .where(
      and(
        eq(subtitles.mediaUnitId, mediaUnitId),
        kind === "form" ? eq(wordForms.id, id) : eq(wordForms.lemmaId, id),
      ),
    )
    .orderBy(asc(subtitles.startTime), asc(occurrences.positionStart))
    .all();
}

/** Untertitel rund um einen Untertitel (für den Satzkontext), in Millisekunden-Fenster. */
export async function getSubtitleContext(db: Db, subtitleId: number, beforeMs = 5000, afterMs = 5000) {
  const target = await db.select().from(subtitles).where(eq(subtitles.id, subtitleId)).get();
  if (!target) return null;

  return await db
    .select({ id: subtitles.id, startTime: subtitles.startTime, endTime: subtitles.endTime, text: subtitles.text })
    .from(subtitles)
    .where(
      and(
        eq(subtitles.mediaUnitId, target.mediaUnitId),
        lte(subtitles.startTime, target.endTime + afterMs),
        gte(subtitles.endTime, target.startTime - beforeMs),
      ),
    )
    .orderBy(asc(subtitles.startTime))
    .all();
}
