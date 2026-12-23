import { and, asc, eq, inArray } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmas, occurrences, wordForms, type LearningMode } from "../db/schema.js";
import type { NativeLanguage } from "../languages.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { addMeanings, FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { stageOf, type Stage } from "./learnable.js";

/** Ein Wort im Satz mit seinen Bedeutungen */
export interface SentenceWord {
  formId: number;
  lemmaId: number;
  /** UTF-16-Offsets im Text der Untertitelzeile */
  start: number;
  end: number;
  /** Form im Satz, z. B. 食べました */
  text: string;
  baseForm: string;
  reading: string | null;
  grammar: string | null;
  /** Bedeutungen in der eigenen Sprache, wenn möglich passend zur Form gebeugt */
  meanings: string[];
  /** Nur bei gebeugten Bedeutungen: die der Grundform */
  baseMeanings: string[];
  /** Partikel, Hilfsverben, Artikel usw. */
  functionWord: boolean;
}

/** Zum Nachschlagen und Lernen auf der Lernkarte und im Player */
export interface LearnerWord extends Omit<SentenceWord, "formId" | "lemmaId"> {
  /** Was davon gelernt wird, je nach Lernmodus die Form oder die Grundform */
  kind: LearningMode;
  id: number;
  stage: Stage;
}

/** Alle Wörter einer Untertitelzeile in der Reihenfolge des Satzes, auch Funktionswörter. */
export async function getSentenceWords(db: Db, subtitleId: number, native: NativeLanguage): Promise<SentenceWord[]> {
  const rows = await db
    .select({
      start: occurrences.positionStart,
      end: occurrences.positionEnd,
      text: wordForms.surface,
      tags: wordForms.grammar,
      formId: wordForms.id,
      lemmaId: lemmas.id,
      baseForm: lemmas.baseForm,
      reading: lemmas.reading,
      pos: lemmas.pos,
    })
    .from(occurrences)
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .where(and(eq(occurrences.subtitleId, subtitleId), eq(lemmas.removed, false)))
    .orderBy(asc(occurrences.positionStart))
    .all();
  if (rows.length === 0) return [];

  const words = rows.map((row) => ({ ...row, meanings: [] as string[], baseMeanings: [] as string[] }));
  await addMeanings(db, "form", words, native);
  return words.map(({ tags, pos, ...word }) => ({
    ...word,
    grammar: tags.length ? formatGrammar(tags) : null,
    functionWord: FUNCTION_WORD_POS.includes(pos),
  }));
}

/** Dieselben Wörter mit dem Lernstand eines Nutzers */
export async function getLearnerWords(
  db: Db,
  subtitleId: number,
  { userId, mode, native }: { userId: number; mode: LearningMode; native: NativeLanguage },
): Promise<LearnerWord[]> {
  const words = (await getSentenceWords(db, subtitleId, native)).map(({ formId, lemmaId, ...word }) => ({ ...word, id: mode === "form" ? formId : lemmaId }));
  if (words.length === 0) return [];
  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const rows = await db
    .select({ target, stage: stageOf(learningProgress.status, learningProgress.card) })
    .from(learningProgress)
    .where(and(eq(learningProgress.userId, userId), inArray(target, words.map((word) => word.id))))
    .all();
  const stages = new Map(rows.map((row) => [row.target, row.stage]));
  return words.map((word) => ({ ...word, kind: mode, stage: stages.get(word.id) ?? "new" }));
}
