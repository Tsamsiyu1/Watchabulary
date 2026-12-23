import { sql } from "drizzle-orm";

import { mediaArtwork, type MediaArtwork } from "../artwork/artwork.js";
import type { Db } from "../db/index.js";
import { media, mediaUnits, type LearningMode } from "../db/schema.js";
import { isVisible } from "../users/access.js";
import { comprehensionPercent, countsForComprehension } from "./comprehension.js";
import { isUnderstood } from "./learnable.js";

const understoodEntry = isUnderstood(sql`lp.status`, sql`lp.card`);

interface Understood {
  /** Gesprochene Wörter, jede Wiederholung zählt */
  total: number;
  understood: number;
  percent: number;
}

export interface RankedUnit extends Understood {
  id: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
}

export interface RankedMedia extends Understood {
  id: number;
  title: string;
  type: string;
  author: string | null;
  artwork: MediaArtwork;
  /** In der Reihenfolge der Serie */
  units: RankedUnit[];
}

/**
 * Verstandene und gezählte Wörter jeder Folge, die der Nutzer sehen darf, nach denselben Regeln wie getComprehension.
 *
 * Alle Folgen kommen aus einer Abfrage: Ob eine Form zählt und verstanden wird, steht einmal für alle fest, danach
 * wird nur noch gezählt.
 */
async function countByUnit(db: Db, userId: number, mode: LearningMode) {
  const own = mode === "form" ? sql`lp.form_id = wf.id` : sql`lp.lemma_id = wf.lemma_id`;
  const understoodLemmas =
    mode === "form"
      ? sql`SELECT known.lemma_id FROM learning_progress lp JOIN word_forms known ON known.id = lp.form_id WHERE lp.user_id = ${userId} AND ${understoodEntry}`
      : sql`SELECT lp.lemma_id FROM learning_progress lp WHERE lp.user_id = ${userId} AND lp.lemma_id IS NOT NULL AND ${understoodEntry}`;
  const rows = await db.rows<{ unit: number; total: number; understood: number }>(sql`
    WITH forms AS MATERIALIZED (
      SELECT wf.id, CASE WHEN wf.lemma_id IN (${understoodLemmas}) THEN 1 ELSE 0 END AS understood
      FROM word_forms wf
      JOIN lemmas l ON l.id = wf.lemma_id
      LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${own}
      WHERE ${countsForComprehension} AND coalesce(lp.status, 'new') <> 'ignored'
    )
    SELECT s.media_unit_id AS unit, count(*) AS total, sum(forms.understood) AS understood
    FROM media_units mu
    JOIN subtitles s ON s.media_unit_id = mu.id
    JOIN occurrences o ON o.subtitle_id = s.id
    JOIN forms ON forms.id = o.form_id
    WHERE ${isVisible(userId, sql`mu.media_id`)}
    GROUP BY s.media_unit_id
  `);
  return new Map(rows.map((row) => [row.unit, row]));
}

const byShare = (a: Understood, b: Understood) => b.understood / b.total - a.understood / a.total;

/** Was der Nutzer sehen darf, das Verständlichste zuerst. Titel und Folgen ohne lernbare Wörter fehlen. */
export async function getUpNext(db: Db, userId: number, mode: LearningMode): Promise<RankedMedia[]> {
  const counts = await countByUnit(db, userId, mode);
  const titles = await db.select().from(media).where(isVisible(userId, media.id)).orderBy(media.title, media.id).all();
  const units = await db
    .select({ id: mediaUnits.id, mediaId: mediaUnits.mediaId, season: mediaUnits.season, number: mediaUnits.number, title: mediaUnits.title, type: mediaUnits.type })
    .from(mediaUnits)
    .where(isVisible(userId))
    .orderBy(sql`${mediaUnits.season} IS NULL`, mediaUnits.season, mediaUnits.number, mediaUnits.id)
    .all();

  const ranked = new Map<number, RankedUnit[]>();
  for (const { mediaId, ...unit } of units) {
    const count = counts.get(unit.id);
    if (!count) continue;
    const { total, understood } = count;
    const list = ranked.get(mediaId) ?? [];
    ranked.set(mediaId, list);
    list.push({ ...unit, total, understood, percent: comprehensionPercent(understood, total) });
  }

  return titles
    .flatMap((entry) => {
      const own = ranked.get(entry.id);
      if (!own) return [];
      const total = own.reduce((sum, unit) => sum + unit.total, 0);
      const understood = own.reduce((sum, unit) => sum + unit.understood, 0);
      return [{
        id: entry.id,
        title: entry.title,
        type: entry.type,
        author: entry.author,
        artwork: mediaArtwork(entry),
        total,
        understood,
        percent: comprehensionPercent(understood, total),
        units: own,
      }];
    })
    .sort(byShare);
}
