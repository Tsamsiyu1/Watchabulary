import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { isVisible } from "../users/access.js";
import { getLearningLanguage } from "../users/settings.js";
import { lemmaIsLearnable, stageOf } from "./learnable.js";

/**
 * Lernfortschritt einer Episode, eines Films oder einer ganzen Serie.
 *
 * Der Lernstand hängt am Wort (bzw. an der Form), nicht an der Episode:
 * Wer 食べる einmal lernt, hat es in jeder Folge gelernt, in der es vorkommt.
 */
export interface VocabularyProgress {
  /** Verschiedene lernbare Vokabeln (ohne Funktionswörter und Wörter ohne Bedeutung) */
  total: number;
  /** Von Hand als gelernt markiert oder im Trainer erst in Monaten wieder dran, siehe stageOf */
  learned: number;
  /** Schon abgefragt, sitzt aber noch nicht fest */
  learning: number;
  /** Zum Lernen ausgewählt, noch nie abgefragt */
  planned: number;
  ignored: number;
  /** Noch gar nicht angefasst */
  new: number;
  /** Anteil gelernter Vokabeln in Prozent (ohne ignorierte), gerundet */
  percent: number;
}

/** Zählt die Einträge aus learning_progress (als lp) je Lernstand. */
const stage = stageOf(sql`lp.status`, sql`lp.card`);
const statusCounts = sql`
      count(*) FILTER (WHERE ${stage} = 'learned') AS learned,
      count(*) FILTER (WHERE ${stage} = 'learning') AS learning,
      count(*) FILTER (WHERE ${stage} = 'planned') AS planned,
      count(*) FILTER (WHERE ${stage} = 'ignored') AS ignored`;

interface Row {
  key: number;
  total: number;
  learned: number;
  learning: number;
  planned: number;
  ignored: number;
}

const toProgress = (row: Omit<Row, "key">): VocabularyProgress => {
  const relevant = row.total - row.ignored;
  return {
    total: row.total,
    learned: row.learned,
    learning: row.learning,
    planned: row.planned,
    ignored: row.ignored,
    new: row.total - row.learned - row.learning - row.planned - row.ignored,
    percent: relevant > 0 ? Math.round((row.learned / relevant) * 100) : 0,
  };
};

export const emptyProgress = (): VocabularyProgress => toProgress({ total: 0, learned: 0, learning: 0, planned: 0, ignored: 0 });

/** Schlüssel für Folgen ohne Staffel bei der Gruppierung nach Staffel */
export const NO_SEASON = -1;

/**
 * Fortschritt gruppiert nach Episode ("unit"), nach Serie/Film ("media") oder
 * nach den Staffeln einer Serie ("season", `only` ist dann die Serie).
 * Bei "media" zählt jede Vokabel einmal, auch wenn sie in vielen Folgen vorkommt.
 */
export async function getProgress(
  db: Db,
  userId: number,
  mode: LearningMode,
  groupBy: "unit" | "media" | "season",
  /** Nur diese Episode bzw. Serie berechnen */
  only?: number,
): Promise<Map<number, VocabularyProgress>> {
  const target = mode === "form" ? sql`wf.id` : sql`wf.lemma_id`;
  const progressColumn = mode === "form" ? sql`lp.form_id` : sql`lp.lemma_id`;
  const keys = { unit: sql`s.media_unit_id`, media: sql`mu.media_id`, season: sql`coalesce(mu.season, ${NO_SEASON})` };
  const key = keys[groupBy];
  const restricted = groupBy === "season" ? keys.media : key;
  const functionWords = sql.join(
    FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
    sql`, `,
  );

  const rows = await db.rows<Row>(sql`
    WITH items AS (
      SELECT DISTINCT ${key} AS key, ${target} AS target
      FROM occurrences o
      JOIN subtitles s ON s.id = o.subtitle_id
      JOIN media_units mu ON mu.id = s.media_unit_id
      JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id
      WHERE l.pos NOT IN (${functionWords}) AND ${lemmaIsLearnable(sql`l.id`)} AND ${isVisible(userId, sql`mu.media_id`)}
        ${only === undefined ? sql`` : sql`AND ${restricted} = ${only}`}
    )
    SELECT
      items.key AS key,
      count(*) AS total,
      ${statusCounts}
    FROM items
    LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${progressColumn} = items.target
    GROUP BY items.key
  `);

  return new Map(rows.map(({ key: id, ...row }) => [id, toProgress(row)]));
}

/**
 * Wie viele Wörter seiner Lernsprache der Nutzer insgesamt kennt, als Grundformen gezählt wie in der JLPT-Übersicht: Im Formen-Modus
 * reicht eine gelernte Form. Auch Wörter, deren Folge inzwischen gelöscht ist, zählen weiter.
 */
export async function getKnownWords(db: Db, userId: number, mode: LearningMode): Promise<{ known: number; started: number }> {
  const [from, lemmaId] =
    mode === "form"
      ? [sql`learning_progress lp JOIN word_forms wf ON wf.id = lp.form_id`, sql`wf.lemma_id`]
      : [sql`learning_progress lp`, sql`lp.lemma_id`];
  const language = await getLearningLanguage(db, userId);
  const [row] = await db.rows<{ known: number; started: number }>(sql`
    WITH per_lemma AS (
      SELECT l.id,
        max(CASE WHEN ${stage} = 'learned' THEN 1 ELSE 0 END) AS known,
        max(CASE WHEN ${stage} = 'learning' THEN 1 ELSE 0 END) AS started
      FROM ${from} JOIN lemmas l ON l.id = ${lemmaId}
      WHERE lp.user_id = ${userId} AND NOT l.removed AND l.language = ${language}
      GROUP BY l.id
    )
    SELECT count(*) FILTER (WHERE known = 1) AS known, count(*) FILTER (WHERE known = 0 AND started = 1) AS started
    FROM per_lemma
  `);
  return row ?? { known: 0, started: 0 };
}

/** Fortschritt über alles, was der Nutzer sehen darf (jede Vokabel einmal). */
export async function getOverallProgress(db: Db, userId: number, mode: LearningMode): Promise<VocabularyProgress> {
  const target = mode === "form" ? sql`wf.id` : sql`wf.lemma_id`;
  const progressColumn = mode === "form" ? sql`lp.form_id` : sql`lp.lemma_id`;
  const functionWords = sql.join(
    FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
    sql`, `,
  );
  const [row] = await db.rows<Omit<Row, "key">>(sql`
    WITH items AS (
      SELECT DISTINCT ${target} AS target
      FROM occurrences o
      JOIN subtitles s ON s.id = o.subtitle_id
      JOIN media_units mu ON mu.id = s.media_unit_id
      JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id
      WHERE l.pos NOT IN (${functionWords}) AND ${lemmaIsLearnable(sql`l.id`)} AND ${isVisible(userId, sql`mu.media_id`)}
    )
    SELECT
      count(*) AS total,
      ${statusCounts}
    FROM items
    LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${progressColumn} = items.target
  `);
  return row ? toProgress(row) : emptyProgress();
}
