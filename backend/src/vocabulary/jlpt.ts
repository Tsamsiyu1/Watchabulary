import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { jlptWords, type LearningMode } from "../db/schema.js";
import { isVisible } from "../users/access.js";
import { stageOf } from "./learnable.js";

export const JLPT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../resources/jlpt.csv");
export const JLPT_LEVELS = [5, 4, 3, 2, 1] as const;

/**
 * Lädt resources/jlpt.csv in die Tabelle jlpt_words, wenn sie leer ist oder
 * die Datei inzwischen mehr/weniger Einträge hat (z. B. nach einem Update).
 */
export async function syncJlptWords(db: Db, file = JLPT_FILE) {
  const lines = readFileSync(file, "utf8").trim().split(/\r?\n/).slice(1);
  const current = (await db.rows<{ count: number }>(sql`SELECT count(*) AS count FROM jlpt_words`))[0]?.count ?? 0;
  if (current === lines.length) return;

  const rows = lines.map((line) => {
    const [jmdictId, level, kanji, kana] = line.split(",");
    return { jmdictId, level: Number(level), kanji: kanji ?? "", kana: kana ?? "" };
  });
  await db.transaction(async (tx) => {
    await tx.delete(jlptWords).run();
    for (let i = 0; i < rows.length; i += 500) await tx.insert(jlptWords).values(rows.slice(i, i + 500)).run();
  });
}

export interface JlptLevelStats {
  /** 5 = N5 … 1 = N1 */
  level: number;
  /** Wörter der Stufe laut Liste */
  listTotal: number;
  /** Davon in deinen Untertiteln vorhanden */
  inMedia: number;
  /** Davon gelernt (von Hand markiert oder im Trainer) */
  learned: number;
  /** Davon schon abgefragt, aber noch nicht fest */
  learning: number;
  /** Davon zum Lernen ausgewählt, noch nie abgefragt */
  planned: number;
}

/**
 * Wie viele Wörter je JLPT-Stufe in den Medien vorkommen, die der Nutzer sehen darf, und
 * gelernt sind. JLPT-Stufen gelten für Grundformen; im Formen-Modus zählt
 * eine Grundform als gelernt, sobald eine ihrer Formen gelernt ist.
 */
export async function getJlptStats(db: Db, userId: number, mode: LearningMode): Promise<JlptLevelStats[]> {
  const stage = stageOf(sql`lp.status`, sql`lp.card`);
  const progressJoin =
    mode === "lemma"
      ? sql`LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.lemma_id = lj.lemma_id`
      : sql`LEFT JOIN word_forms wf2 ON wf2.lemma_id = lj.lemma_id
            LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.form_id = wf2.id`;

  const rows = await db.rows<{ level: number; inMedia: number; learned: number; learning: number; planned: number }>(sql`
    WITH used AS (
      SELECT DISTINCT wf.lemma_id FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id AND NOT l.removed
      JOIN subtitles s ON s.id = o.subtitle_id
      JOIN media_units mu ON mu.id = s.media_unit_id
      WHERE ${isVisible(userId, sql`mu.media_id`)}
    ),
    per_lemma AS (
      SELECT lj.level, lj.lemma_id,
        max(CASE ${stage} WHEN 'learned' THEN 3 WHEN 'learning' THEN 2 WHEN 'planned' THEN 1 ELSE 0 END) AS best
      FROM lemma_jlpt lj
      JOIN used ON used.lemma_id = lj.lemma_id
      ${progressJoin}
      WHERE lj.level IS NOT NULL
      GROUP BY lj.lemma_id, lj.level
    )
    SELECT level, count(*) AS "inMedia",
      count(*) FILTER (WHERE best = 3) AS learned,
      count(*) FILTER (WHERE best = 2) AS learning,
      count(*) FILTER (WHERE best = 1) AS planned
    FROM per_lemma GROUP BY level
  `);
  const totals = await db.rows<{ level: number; total: number }>(
    sql`SELECT level, count(*) AS total FROM jlpt_words GROUP BY level`,
  );

  return JLPT_LEVELS.map((level) => {
    const row = rows.find((r) => r.level === level);
    return {
      level,
      listTotal: totals.find((t) => t.level === level)?.total ?? 0,
      inMedia: row?.inMedia ?? 0,
      learned: row?.learned ?? 0,
      learning: row?.learning ?? 0,
      planned: row?.planned ?? 0,
    };
  });
}

/** JLPT-Stufen für eine Menge von Grundformen (lemma_id → Stufe). */
export async function jlptLevelsFor(db: Db, lemmaIds: number[]): Promise<Map<number, number>> {
  if (lemmaIds.length === 0) return new Map();
  const rows = await db.rows<{ lemmaId: number; level: number }>(sql`
    SELECT lemma_id AS "lemmaId", level FROM lemma_jlpt
    WHERE level IS NOT NULL AND lemma_id IN (${sql.join(lemmaIds.map((id) => sql`${id}`), sql`, `)})
  `);
  return new Map(rows.map((row) => [row.lemmaId, row.level]));
}
