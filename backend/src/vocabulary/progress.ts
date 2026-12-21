import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";

/**
 * Lernfortschritt einer Episode, eines Films oder einer ganzen Serie.
 *
 * Der Lernstand hängt am Wort (bzw. an der Form), nicht an der Episode:
 * Wer 食べる einmal lernt, hat es in jeder Folge gelernt, in der es vorkommt.
 */
export interface VocabularyProgress {
  /** Verschiedene Vokabeln (ohne Funktionswörter) */
  total: number;
  /** Als "kenne ich" markiert */
  known: number;
  /** Im Trainer gelernt (Karte ist in der Wiederholungsphase) */
  mastered: number;
  /** Im Trainer, aber noch in den Lernschritten oder noch nie geübt */
  learning: number;
  ignored: number;
  /** Noch gar nicht angefasst */
  new: number;
  /** known + mastered */
  learned: number;
  /** Anteil gelernter Vokabeln in Prozent (ohne ignorierte), gerundet */
  percent: number;
}

interface Row {
  key: number;
  total: number;
  known: number;
  mastered: number;
  learning: number;
  ignored: number;
}

const toProgress = (row: Omit<Row, "key">): VocabularyProgress => {
  const learned = row.known + row.mastered;
  const relevant = row.total - row.ignored;
  return {
    total: row.total,
    known: row.known,
    mastered: row.mastered,
    learning: row.learning,
    ignored: row.ignored,
    new: row.total - row.known - row.mastered - row.learning - row.ignored,
    learned,
    percent: relevant > 0 ? Math.round((learned / relevant) * 100) : 0,
  };
};

export const emptyProgress = (): VocabularyProgress => toProgress({ total: 0, known: 0, mastered: 0, learning: 0, ignored: 0 });

/**
 * Fortschritt gruppiert nach Episode ("unit") oder nach Serie/Film ("media").
 * Bei "media" zählt jede Vokabel einmal, auch wenn sie in vielen Folgen vorkommt.
 */
export function getProgress(
  db: Db,
  userId: number,
  mode: LearningMode,
  groupBy: "unit" | "media",
  /** Nur diese Episode bzw. Serie berechnen */
  only?: number,
): Map<number, VocabularyProgress> {
  const target = mode === "form" ? sql`wf.id` : sql`wf.lemma_id`;
  const progressColumn = mode === "form" ? sql`lp.form_id` : sql`lp.lemma_id`;
  const key = groupBy === "unit" ? sql`s.media_unit_id` : sql`mu.media_id`;
  const functionWords = sql.join(
    FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
    sql`, `,
  );

  const rows = db.all<Row>(sql`
    WITH items AS (
      SELECT DISTINCT ${key} AS key, ${target} AS target
      FROM occurrences o
      JOIN subtitles s ON s.id = o.subtitle_id
      JOIN media_units mu ON mu.id = s.media_unit_id
      JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id
      WHERE l.pos NOT IN (${functionWords})
        ${only === undefined ? sql`` : sql`AND ${key} = ${only}`}
    )
    SELECT
      items.key AS key,
      count(*) AS total,
      coalesce(sum(lp.status = 'known'), 0) AS known,
      coalesce(sum(lp.status = 'learning' AND json_extract(lp.card, '$.state') = 2), 0) AS mastered,
      coalesce(sum(lp.status = 'learning' AND coalesce(json_extract(lp.card, '$.state'), 0) <> 2), 0) AS learning,
      coalesce(sum(lp.status = 'ignored'), 0) AS ignored
    FROM items
    LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${progressColumn} = items.target
    GROUP BY items.key
  `);

  return new Map(rows.map(({ key: id, ...row }) => [id, toProgress(row)]));
}

/** Fortschritt über alles, was importiert ist (jede Vokabel einmal). */
export function getOverallProgress(db: Db, userId: number, mode: LearningMode): VocabularyProgress {
  const target = mode === "form" ? sql`wf.id` : sql`wf.lemma_id`;
  const progressColumn = mode === "form" ? sql`lp.form_id` : sql`lp.lemma_id`;
  const functionWords = sql.join(
    FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
    sql`, `,
  );
  const row = db.get<Omit<Row, "key">>(sql`
    WITH items AS (
      SELECT DISTINCT ${target} AS target
      FROM occurrences o
      JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id
      WHERE l.pos NOT IN (${functionWords})
    )
    SELECT
      count(*) AS total,
      coalesce(sum(lp.status = 'known'), 0) AS known,
      coalesce(sum(lp.status = 'learning' AND json_extract(lp.card, '$.state') = 2), 0) AS mastered,
      coalesce(sum(lp.status = 'learning' AND coalesce(json_extract(lp.card, '$.state'), 0) <> 2), 0) AS learning,
      coalesce(sum(lp.status = 'ignored'), 0) AS ignored
    FROM items
    LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${progressColumn} = items.target
  `);
  return row ? toProgress(row) : emptyProgress();
}
