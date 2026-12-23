import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import {
  learningProgress,
  lemmaMeanings,
  lemmas,
  occurrences,
  subtitles,
  wordForms,
  type LearningMode,
} from "../db/schema.js";
import { DEFAULT_NATIVE_LANGUAGE, MEANING_LANGUAGES, pickMeanings, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { ENGLISH_FUNCTION_POS } from "../lib/english/word-list.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { getNativeLanguage } from "../users/settings.js";
import { formMeanings } from "./form-meaning.js";
import { jlptLevelsFor } from "./jlpt.js";
import { stageOf, type Stage } from "./learnable.js";

/** Wortarten, die man meist nicht als eigene Vokabel lernen will. */
export const FUNCTION_WORD_POS = ["PARTICLE", "AUX", "SYMBOL", "OTHER", ENGLISH_FUNCTION_POS];

export interface EpisodeVocabularyItem {
  /** "form" → id ist eine word_forms.id, "lemma" → lemmas.id */
  kind: LearningMode;
  id: number;
  /** Was gelernt wird: die Form (食べました) oder die Grundform (食べる) */
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  /** Nur im Formen-Modus: Grammatik als Text, z. B. "höflich · Vergangenheit" */
  grammar: string | null;
  /** Bedeutungen des gelernten Textes, bei Formen passend gebeugt (won't do statt to do) */
  meanings: string[];
  /** Nur bei gebeugten Formen: Bedeutungen der Grundform */
  baseMeanings: string[];
  /** Im Grundform-Modus: alle Formen, die in der Episode vorkommen */
  forms: string[];
  occurrenceCount: number;
  /** Erstes Vorkommen in der Episode (ms), z. B. zum Hinspringen im Video */
  firstStartTime: number;
  firstSubtitleId: number;
  status: string;
  /** Lernstufe für die Anzeige, siehe stageOf */
  stage: Stage;
  /** JLPT- bzw. CEFR-Stufe der Grundform (5 = N5 … 1 = N1, 6 = A1 … 1 = C2), sonst null */
  jlpt: number | null;
}

export interface EpisodeVocabularyOptions {
  mode: LearningMode;
  userId?: number;
  /** Sprache der Bedeutungen, sonst die eigene des Nutzers */
  language?: NativeLanguage;
  includeFunctionWords?: boolean;
}

/**
 * Vokabelliste einer Episode/eines Films, je nach Lernmodus
 * pro Form oder pro Grundform zusammengefasst, sortiert nach
 * erstem Auftreten.
 */
export async function getEpisodeVocabulary(
  db: Db,
  mediaUnitId: number,
  options: EpisodeVocabularyOptions,
): Promise<EpisodeVocabularyItem[]> {
  const { mode, userId, includeFunctionWords = false } = options;
  const language = options.language ?? (userId === undefined ? DEFAULT_NATIVE_LANGUAGE : await getNativeLanguage(db, userId));

  const rows = await db
    .select({
      formId: wordForms.id,
      surface: wordForms.surface,
      grammar: wordForms.grammar,
      lemmaId: lemmas.id,
      baseForm: lemmas.baseForm,
      reading: lemmas.reading,
      pos: lemmas.pos,
      subtitleId: subtitles.id,
      startTime: subtitles.startTime,
    })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .where(
      and(
        eq(subtitles.mediaUnitId, mediaUnitId),
        eq(lemmas.removed, false),
        includeFunctionWords ? undefined : notInArray(lemmas.pos, FUNCTION_WORD_POS),
      ),
    )
    .orderBy(asc(subtitles.startTime), asc(occurrences.positionStart))
    .all();

  const items = new Map<number, EpisodeVocabularyItem & { lemmaId: number; tags: string[] }>();

  for (const row of rows) {
    const id = mode === "form" ? row.formId : row.lemmaId;
    const item = items.get(id);

    if (item) {
      item.occurrenceCount++;
      if (!item.forms.includes(row.surface)) item.forms.push(row.surface);
      continue;
    }

    items.set(id, {
      kind: mode,
      id,
      lemmaId: row.lemmaId,
      text: mode === "form" ? row.surface : row.baseForm,
      baseForm: row.baseForm,
      reading: row.reading,
      pos: row.pos,
      grammar: mode === "form" && row.grammar.length ? formatGrammar(row.grammar) : null,
      tags: row.grammar,
      meanings: [],
      baseMeanings: [],
      forms: [row.surface],
      occurrenceCount: 1,
      firstStartTime: row.startTime,
      firstSubtitleId: row.subtitleId,
      status: "new",
      stage: "new",
      jlpt: null,
    });
  }

  if (items.size === 0) return [];

  await addMeanings(db, mode, [...items.values()], language);

  const jlpt = await jlptLevelsFor(db, [...new Set([...items.values()].map((i) => i.lemmaId))]);
  for (const item of items.values()) item.jlpt = jlpt.get(item.lemmaId) ?? null;

  // Lernstand im passenden Modus
  if (userId !== undefined) {
    const column = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
    const progress = await db
      .select({ targetId: column, status: learningProgress.status, stage: stageOf(learningProgress.status, learningProgress.card) })
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), inArray(column, [...items.keys()])))
      .all();
    for (const row of progress) {
      const item = row.targetId != null ? items.get(row.targetId) : undefined;
      if (item) Object.assign(item, { status: row.status, stage: row.stage });
    }
  }

  return [...items.values()].map(({ lemmaId: _lemmaId, tags: _tags, ...item }) => item);
}

type Described = Pick<EpisodeVocabularyItem, "text" | "baseForm" | "pos" | "meanings" | "baseMeanings"> & { lemmaId: number; tags: string[] };

/** Trägt die Bedeutungen ein, bei Formen passend gebeugt. `tags` ist die Grammatik der Form. */
export async function addMeanings(db: Db, mode: LearningMode, items: Described[], native: NativeLanguage): Promise<void> {
  // Bedeutungen der Grundformen laden
  const lemmaIds = [...new Set(items.map((i) => i.lemmaId))];
  const meanings = new Map<number, { wordLanguage: LearningLanguage; language: string; meaning: string }[]>();
  for (const row of await db
    .select({ lemmaId: lemmaMeanings.lemmaId, wordLanguage: lemmas.language, language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .innerJoin(lemmas, eq(lemmaMeanings.lemmaId, lemmas.id))
    .where(inArray(lemmaMeanings.lemmaId, lemmaIds))
    .orderBy(asc(lemmaMeanings.position))
    .all()) {
    const list = meanings.get(row.lemmaId) ?? [];
    list.push(row);
    meanings.set(row.lemmaId, list);
  }

  for (const item of items) {
    const all = meanings.get(item.lemmaId) ?? [];
    item.meanings = pickMeanings(all, native);
    if (mode === "form" && all[0]?.wordLanguage === "ja" && isEnglish(all, native)) {
      const base = item.meanings;
      item.meanings = formMeanings({ surface: item.text, baseForm: item.baseForm, pos: item.pos, grammar: item.tags }, base);
      if (item.meanings.join() !== base.join()) item.baseMeanings = base;
    }
  }
}

/** Zeigt pickMeanings hier englische Bedeutungen? Nur die lassen sich beugen. */
export const isEnglish = (all: readonly { language: string }[], native: NativeLanguage): boolean =>
  all.some((m) => m.language === MEANING_LANGUAGES.en) && (native === "en" || !all.some((m) => m.language === MEANING_LANGUAGES[native]));

/** Anzahl der Vokabeln einer Episode im jeweiligen Modus. */
export async function countEpisodeVocabulary(db: Db, mediaUnitId: number, mode: LearningMode): Promise<number> {
  const column = mode === "form" ? wordForms.id : lemmas.id;
  const row = await db
    .select({ count: sql<number>`count(distinct ${column})` })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .where(and(eq(subtitles.mediaUnitId, mediaUnitId), eq(lemmas.removed, false), notInArray(lemmas.pos, FUNCTION_WORD_POS)))
    .get();
  return row?.count ?? 0;
}
