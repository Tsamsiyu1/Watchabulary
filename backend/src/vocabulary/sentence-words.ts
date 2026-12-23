import { and, asc, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmas, occurrences, wordForms } from "../db/schema.js";
import type { NativeLanguage } from "../languages.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { addMeanings, FUNCTION_WORD_POS } from "./episode-vocabulary.js";

/** Ein Wort im Satz, zum Nachschlagen auf der Lernkarte */
export interface SentenceWord {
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

/** Alle Wörter einer Untertitelzeile in der Reihenfolge des Satzes, auch Funktionswörter. */
export async function getSentenceWords(db: Db, subtitleId: number, native: NativeLanguage): Promise<SentenceWord[]> {
  const rows = await db
    .select({
      start: occurrences.positionStart,
      end: occurrences.positionEnd,
      text: wordForms.surface,
      tags: wordForms.grammar,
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
  return words.map(({ lemmaId: _lemmaId, tags, pos, ...word }) => ({
    ...word,
    grammar: tags.length ? formatGrammar(tags) : null,
    functionWord: FUNCTION_WORD_POS.includes(pos),
  }));
}
