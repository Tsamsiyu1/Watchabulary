import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { cefrWords, jlptWords, type LearningMode } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import { CEFR_FILE, ENGLISH_FUNCTION_POS } from "../lib/english/word-list.js";
import { isVisible } from "../users/access.js";
import { getLearningLanguage } from "../users/settings.js";
import { stageOf } from "./learnable.js";

export const JLPT_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../resources/jlpt.csv");
export const JLPT_LEVELS = [5, 4, 3, 2, 1] as const;

/** Wie bei JLPT heißt mehr: leichter, 6 = A1 … 1 = C2 */
export const CEFR_NAMES = ["C2", "C1", "B2", "B1", "A2", "A1"] as const;
export const CEFR_LEVELS = [6, 5, 4, 3, 2, 1] as const;

/** Alle Stufen einer Sprache, die leichteste zuerst */
export const levelsOf = (language: LearningLanguage): readonly number[] => (language === "en" ? CEFR_LEVELS : JLPT_LEVELS);
export const levelName = (language: LearningLanguage, level: number): string => (language === "en" ? CEFR_NAMES[level - 1] : `N${level}`);

const readRows = (file: string) => readFileSync(file, "utf8").trim().split(/\r?\n/).slice(1).map((line) => line.split(","));

/**
 * Lädt resources/jlpt.csv und resources/cefr.csv in ihre Tabellen, wenn dort nichts steht oder
 * die Datei inzwischen mehr/weniger Einträge hat (z. B. nach einem Update).
 */
export async function syncLevels(db: Db) {
  await sync(
    db,
    jlptWords,
    readRows(JLPT_FILE).map(([jmdictId, level, kanji, kana]) => ({ jmdictId, level: Number(level), kanji: kanji ?? "", kana: kana ?? "" })),
  );
  // Funktionswörter stehen nur für die Textanalyse in der Datei, lernen lassen sie sich nicht
  await sync(
    db,
    cefrWords,
    readRows(CEFR_FILE)
      .filter(([, pos]) => pos !== ENGLISH_FUNCTION_POS)
      .map(([baseForm, pos, level]) => ({ baseForm, pos, level: CEFR_NAMES.indexOf(level as (typeof CEFR_NAMES)[number]) + 1 })),
  );
}

async function sync<T extends typeof jlptWords | typeof cefrWords>(db: Db, table: T, rows: T["$inferInsert"][]) {
  const [{ count }] = await db.rows<{ count: number }>(sql`SELECT count(*) AS count FROM ${table}`);
  if (count === rows.length) return;
  await db.transaction(async (tx) => {
    await tx.delete(table).run();
    for (let i = 0; i < rows.length; i += 500) await tx.insert(table).values(rows.slice(i, i + 500) as never).run();
  });
}

export interface JlptLevelStats {
  /** 5 = N5 … 1 = N1, bei Englisch 6 = A1 … 1 = C2 */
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
 * Wie viele Wörter je Stufe (JLPT bzw. CEFR) in den Medien vorkommen, die der Nutzer sehen darf, und
 * gelernt sind, in seiner Lernsprache. Die Stufen gelten für Grundformen; im Formen-Modus zählt
 * eine Grundform als gelernt, sobald eine ihrer Formen gelernt ist.
 */
export async function getJlptStats(db: Db, userId: number, mode: LearningMode): Promise<JlptLevelStats[]> {
  const language = await getLearningLanguage(db, userId);
  const stage = stageOf(sql`lp.status`, sql`lp.card`);
  const progressJoin =
    mode === "lemma"
      ? sql`LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.lemma_id = lj.lemma_id`
      : sql`LEFT JOIN word_forms wf2 ON wf2.lemma_id = lj.lemma_id
            LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.form_id = wf2.id`;

  const rows = await db.rows<{ level: number; inMedia: number; learned: number; learning: number; planned: number }>(sql`
    WITH used AS (
      SELECT DISTINCT wf.lemma_id FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id
      JOIN lemmas l ON l.id = wf.lemma_id AND NOT l.removed AND l.language = ${language}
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
    sql`SELECT level, count(*) AS total FROM ${language === "en" ? cefrWords : jlptWords} GROUP BY level`,
  );

  return levelsOf(language).map((level) => {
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
