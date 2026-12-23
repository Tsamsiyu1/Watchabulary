import { and, eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmas, wordForms, type LearningMode } from "../db/schema.js";
import { pickMeanings, type NativeLanguage } from "../languages.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import { inOwnList, occursVisibly } from "../users/access.js";
import { describeWords, type JlptVocabularyItem } from "../vocabulary/jlpt-vocabulary.js";
import type { Stage } from "../vocabulary/learnable.js";
import type { Kanjidic, KanjidicEntry } from "./kanjidic.js";
import { strokesOf } from "./strokes.js";

/** Genau ein Kanji, keine Kana und keine Zeichen wie 々 */
export const isKanji = (text: string): boolean => /^\p{Unified_Ideograph}$/u.test(text);

export interface KanjiDetails extends Omit<KanjidicEntry, "meanings"> {
  character: string;
  /** In der eigenen Sprache, wenn KANJIDIC2 sie hat, sonst auf Englisch */
  meanings: string[];
  /** Das Kanji allein als Wort, laut JMdict. Dort gibt es auch deutsche Bedeutungen. */
  word: { reading: string | null; meanings: string[] } | null;
  /** Striche in Schreibreihenfolge als SVG-Pfade in einem Quadrat von 109 × 109 */
  strokes: string[] | null;
  /** Wörter des Nutzers mit diesem Kanji */
  words: JlptVocabularyItem[];
  /** false, solange KANJIDIC2 noch nicht geladen ist */
  installed: boolean;
}

const EMPTY: KanjidicEntry = { on: [], kun: [], meanings: {}, strokeCount: null, grade: null, frequency: null };

export async function getKanji(
  db: Db,
  userId: number,
  character: string,
  options: { mode: LearningMode; native: NativeLanguage; kanjidic: Kanjidic | null; dictionary: Dictionary | null },
): Promise<KanjiDetails> {
  const { mode, native, kanjidic, dictionary } = options;
  const { meanings, ...entry } = kanjidic?.get(character) ?? EMPTY;
  const strokes = await strokesOf(character);
  return {
    character,
    ...entry,
    strokeCount: entry.strokeCount ?? strokes?.length ?? null,
    meanings: (meanings[native]?.length ? meanings[native] : meanings.en) ?? [],
    word: await asWord(dictionary, character, native),
    strokes,
    words: await ownWords(db, userId, mode, character),
    installed: kanjidic !== null,
  };
}

async function asWord(dictionary: Dictionary | null, character: string, native: NativeLanguage): Promise<KanjiDetails["word"]> {
  const entry = await dictionary?.lookup(character, "NOUN");
  // Als Familien- oder Ortsname gibt es fast jedes Kanji
  if (!entry?.meanings.length || entry.jmdictId?.startsWith("name:")) return null;
  return { reading: entry.reading, meanings: pickMeanings(entry.meanings.map(({ language, text }) => ({ language, meaning: text })), native) };
}

const ORDER: Record<Stage, number> = { learning: 0, learned: 1, planned: 2, new: 3, ignored: 4 };

/** Wörter mit dem Kanji aus sichtbaren Medien, eigenen Listen und dem Trainer. Schon Gelerntes zuerst, dann häufige. */
async function ownWords(db: Db, userId: number, mode: LearningMode, character: string): Promise<JlptVocabularyItem[]> {
  const started = sql`EXISTS (
    SELECT 1 FROM ${learningProgress} WHERE ${learningProgress.userId} = ${userId} AND ${learningProgress.lastSeenAt} IS NOT NULL
      AND (${learningProgress.lemmaId} = ${lemmas.id} OR ${learningProgress.formId} IN (SELECT kf.id FROM ${wordForms} kf WHERE kf.lemma_id = ${lemmas.id}))
  )`;
  const items = await describeWords(
    db,
    userId,
    mode,
    and(
      eq(lemmas.language, "ja"),
      eq(lemmas.removed, false),
      sql`${lemmas.baseForm} LIKE ${`%${character}%`}`,
      sql`(${occursVisibly(userId, "lemma", lemmas.id)} OR ${inOwnList(userId, lemmas.id)} OR ${started})`,
    )!,
  );
  return items.sort((a, b) => ORDER[a.stage] - ORDER[b.stage] || b.occurrenceCount - a.occurrenceCount || a.lemmaId - b.lemmaId);
}
