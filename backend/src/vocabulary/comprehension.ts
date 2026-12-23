import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";
import { getNativeLanguage } from "../users/settings.js";
import { addMeanings, FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { jlptLevelsFor } from "./jlpt.js";
import { cardStateOf, lemmaIsLearnable, stageOf, type Stage } from "./learnable.js";

/** So viele Wörter schlägt die Vorbereitung auf eine Folge vor */
export const PREPARATION_WORDS = 20;

export interface PreparationWord {
  /** "form" → id ist eine word_forms.id, "lemma" → lemmas.id */
  kind: LearningMode;
  id: number;
  text: string;
  baseForm: string;
  reading: string | null;
  meanings: string[];
  /** So oft fällt das Wort in der Folge, alle Formen zusammen */
  occurrenceCount: number;
  stage: Stage;
  /** JLPT- bzw. CEFR-Stufe der Grundform, sonst null */
  jlpt: number | null;
}

export interface Comprehension {
  /** Gesprochene Wörter der Folge, jede Wiederholung zählt */
  total: number;
  understood: number;
  /** Abgerundet, 100 heißt also wirklich alles */
  percent: number;
  /** Anteil, wenn man die Wörter aus `words` auch noch kann */
  percentWithWords: number;
  /** Unverstandene Wörter, die am meisten bringen */
  words: PreparationWord[];
}

interface FormRow {
  formId: number;
  surface: string;
  grammar: string;
  lemmaId: number;
  baseForm: string;
  reading: string | null;
  pos: string;
  count: number;
  firstStart: number;
}

interface ProgressRow {
  target: number;
  lemmaId: number;
  stage: Stage;
  understood: number;
}

/** Je weiter eine Form im Trainer ist, desto eher wird sie statt einer anderen vorgeschlagen */
const formRank = (stage: Stage) => (stage === "learning" ? 2 : stage === "planned" ? 1 : 0);

/** Bedingung: Das Wort (lemmas als l) zählt beim Verständnis mit. Ignorierte Wörter fallen erst mit dem Lernstand heraus. */
export const countsForComprehension = sql`l.pos NOT IN (${sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `)})
      AND coalesce(l.jmdict_id, '') NOT LIKE 'name:%'
      AND ${lemmaIsLearnable(sql`l.id`)}`;

/** Bedingung: Der Eintrag in learning_progress (als lp) gilt als verstanden. */
export const isUnderstood = sql`(${stageOf(sql`lp.status`, sql`lp.card`)} = 'learned' OR (lp.status = 'learning' AND ${cardStateOf(sql`lp.card`)} = 2))`;

/** Abgerundet, 100 heißt also wirklich alles */
export const comprehensionPercent = (understood: number, total: number) => (total > 0 ? Math.floor((understood / total) * 100) : 0);

/**
 * Wie viel vom Gesprochenen man versteht und welche Wörter am meisten dazu beitragen würden.
 *
 * Anders als beim Lernfortschritt (getProgress) zählt jedes Vorkommen, und ein Wort gilt schon als verstanden, wenn
 * es im Trainer die Lernschritte hinter sich hat, nicht erst nach Monaten. Im Formen-Modus reicht wie bei JLPT eine
 * Form: Wer 食べる kennt, versteht auch 食べました. Außen vor bleiben Funktionswörter, Eigennamen (JMnedict),
 * ignorierte Wörter und solche ohne Bedeutung.
 */
async function rankWords(db: Db, userId: number, mode: LearningMode, mediaUnitId: number) {
  const forms = await db.rows<FormRow>(sql`
    SELECT wf.id AS "formId", wf.surface, wf.grammar, l.id AS "lemmaId", l.base_form AS "baseForm", l.reading, l.pos,
      count(*) AS count, min(s.start_time) AS "firstStart"
    FROM subtitles s
    JOIN occurrences o ON o.subtitle_id = s.id
    JOIN word_forms wf ON wf.id = o.form_id
    JOIN lemmas l ON l.id = wf.lemma_id
    WHERE s.media_unit_id = ${mediaUnitId}
      AND ${countsForComprehension}
    GROUP BY wf.id, l.id
  `);

  const from =
    mode === "form"
      ? sql`learning_progress lp JOIN word_forms wf ON wf.id = lp.form_id`
      : sql`learning_progress lp`;
  const [target, lemmaId] = mode === "form" ? [sql`lp.form_id`, sql`wf.lemma_id`] : [sql`lp.lemma_id`, sql`lp.lemma_id`];
  const stage = stageOf(sql`lp.status`, sql`lp.card`);
  const progress = await db.rows<ProgressRow>(sql`
    SELECT ${target} AS target, ${lemmaId} AS "lemmaId", ${stage} AS stage,
      CASE WHEN ${isUnderstood} THEN 1 ELSE 0 END AS understood
    FROM ${from}
    WHERE lp.user_id = ${userId} AND ${target} IS NOT NULL
  `);
  const stages = new Map(progress.map((row) => [row.target, row.stage]));
  const understoodLemmas = new Set(progress.filter((row) => row.understood).map((row) => row.lemmaId));

  const stageFor = (form: FormRow) => stages.get(mode === "form" ? form.formId : form.lemmaId) ?? "new";
  const groups = new Map<number, FormRow[]>();
  for (const form of forms) {
    if (stageFor(form) === "ignored") continue;
    groups.set(form.lemmaId, [...(groups.get(form.lemmaId) ?? []), form]);
  }

  let total = 0;
  let understood = 0;
  const open: { form: FormRow; stage: Stage; count: number; firstStart: number }[] = [];
  for (const [id, group] of groups) {
    const count = group.reduce((sum, form) => sum + form.count, 0);
    total += count;
    if (understoodLemmas.has(id)) {
      understood += count;
      continue;
    }
    const [form] = group.sort((a, b) => formRank(stageFor(b)) - formRank(stageFor(a)) || b.count - a.count || a.formId - b.formId);
    open.push({ form, stage: stageFor(form), count, firstStart: Math.min(...group.map((f) => f.firstStart)) });
  }

  // Bei gleich vielen Vorkommen zuerst, was auch in den übrigen Folgen oft fällt
  const everywhere = new Map(
    (
      await db.rows<{ lemmaId: number; count: number }>(sql`
        SELECT wf.lemma_id AS "lemmaId", count(*) AS count
        FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id
        GROUP BY wf.lemma_id
      `)
    ).map((row) => [row.lemmaId, row.count]),
  );
  const overall = (word: (typeof open)[number]) => everywhere.get(word.form.lemmaId) ?? 0;
  open.sort((a, b) => b.count - a.count || overall(b) - overall(a) || a.firstStart - b.firstStart || a.form.lemmaId - b.form.lemmaId);
  return { total, understood, words: open.slice(0, PREPARATION_WORDS) };
}

/** IDs der vorgeschlagenen Formen bzw. Grundformen, die wichtigste zuerst. */
export async function getPreparationTargets(db: Db, userId: number, mode: LearningMode, mediaUnitId: number): Promise<number[]> {
  const { words } = await rankWords(db, userId, mode, mediaUnitId);
  return words.map(({ form }) => (mode === "form" ? form.formId : form.lemmaId));
}

export async function getComprehension(
  db: Db,
  userId: number,
  mode: LearningMode,
  mediaUnitId: number,
): Promise<Comprehension> {
  const { total, understood, words } = await rankWords(db, userId, mode, mediaUnitId);
  const described = words.map(({ form, stage, count }) => ({
    kind: mode,
    id: mode === "form" ? form.formId : form.lemmaId,
    lemmaId: form.lemmaId,
    text: mode === "form" ? form.surface : form.baseForm,
    baseForm: form.baseForm,
    reading: form.reading,
    pos: form.pos,
    tags: JSON.parse(form.grammar) as string[],
    meanings: [] as string[],
    baseMeanings: [] as string[],
    occurrenceCount: count,
    stage,
  }));
  if (described.length) await addMeanings(db, mode, described, await getNativeLanguage(db, userId));
  const jlpt = await jlptLevelsFor(db, described.map((word) => word.lemmaId));

  return {
    total,
    understood,
    percent: comprehensionPercent(understood, total),
    percentWithWords: comprehensionPercent(understood + described.reduce((sum, word) => sum + word.occurrenceCount, 0), total),
    words: described.map(({ lemmaId, pos: _pos, tags: _tags, baseMeanings: _base, ...word }) => ({ ...word, jlpt: jlpt.get(lemmaId) ?? null })),
  };
}
