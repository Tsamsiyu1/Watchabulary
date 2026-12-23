import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmas, occurrences, subtitles, vocabularyLists, vocabularyListWords, wordForms } from "../db/schema.js";
import type { TextAnalyzer } from "../lib/analyzer.js";
import { isRomaji, romajiMatches, soundKey, toHiragana } from "../lib/japanese/romaji.js";

/** Lückentext: das fehlende Wort eines Satzes, wie es der Nutzer getippt hat */
export interface TypedAnswer {
  text: string;
  /** Der Satz auf der Karte und wo die Lücke darin beginnt. Ohne Satz (Wort nur aus einer Liste) gilt das Wort der Karte. */
  subtitleId?: number;
  positionStart?: number;
}

export interface TypedResult {
  /** form: das richtige Wort in einer anderen Form, z. B. 食べる statt 食べました */
  result: "correct" | "form" | "wrong";
  /** Was in der Lücke steht */
  answer: string;
  /** Dessen Lesung in Hiragana, null ohne Kanji */
  reading: string | null;
}

/** Ein Wort, mit dem die Eingabe verglichen wird */
interface Target {
  surface: string;
  /** Mögliche Lesungen in Kana */
  readings: string[];
  /** Übliche Schreibung laut Textanalyse. Gleich bei わかる, 分かる und 解る. */
  dictionaryForm: string | null;
}

const KANJI = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Ohne Satzzeichen, Leerraum und Unterschiede in Breite und Groß-/Kleinschreibung */
const clean = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, "")
    .replace(/\s+/g, " ");

/** Lesung des Stücks von `start` bis `end`. null, wenn die Textanalyse dort anders trennt oder keine kennt. */
function readingAt(tokenizer: TextAnalyzer, text: string, start: number, end: number): string | null {
  let result = "";
  let position = start;
  for (const part of tokenizer.furigana(text)) {
    if (part.end <= start || part.start >= end) continue;
    if (part.start < position || part.end > end) return null;
    result += text.slice(position, part.start) + part.reading;
    position = part.end;
  }
  result += text.slice(position, end);
  return KANJI.test(result) ? null : toHiragana(result);
}

/** Passt die Eingabe zu diesem Wort? Im Japanischen in Kanji, Kana oder Romaji. */
function matches(tokenizer: TextAnalyzer, typed: string, { surface, readings, dictionaryForm }: Target): boolean {
  const text = clean(typed);
  if (!text) return false;
  if (text === clean(surface)) return true;
  if (tokenizer.language !== "ja") return false;
  if (isRomaji(text)) return readings.some((reading) => romajiMatches(text, reading));

  // Die japanische Tastatur lässt am Ende manchmal ein n stehen: ほn
  const japanese = text.replace(/ /g, "").replace(/n$/, "ん");
  if (!KANJI.test(japanese)) return KANA.test(japanese) && readings.some((reading) => soundKey(reading) === soundKey(japanese));

  // Andere Schreibung desselben Worts. 橋 klingt wie 箸, ist aber ein anderes.
  const { units } = tokenizer.tokenize(japanese);
  if (units.length !== 1 || !dictionaryForm || units[0].dictionaryForm !== dictionaryForm) return false;
  const reading = readingAt(tokenizer, japanese, 0, japanese.length);
  return reading !== null && readings.some((other) => soundKey(other) === soundKey(reading));
}

/** Prüft, was in die Lücke einer Karte getippt wurde. null, wenn es die Karte oder die Stelle nicht gibt. */
export async function checkTypedAnswer(db: Db, tokenizer: TextAnalyzer, userId: number, progressId: number, typed: TypedAnswer): Promise<TypedResult | null> {
  const progress = await db
    .select({ formId: learningProgress.formId, lemmaId: learningProgress.lemmaId })
    .from(learningProgress)
    .where(and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId)))
    .get();
  const form = progress?.formId != null ? await db.select().from(wordForms).where(eq(wordForms.id, progress.formId)).get() : undefined;
  const lemmaId = form?.lemmaId ?? progress?.lemmaId;
  const lemma = lemmaId != null ? await db.select().from(lemmas).where(eq(lemmas.id, lemmaId)).get() : undefined;
  if (!lemma) return null;

  const inLists = await db
    .select({ reading: vocabularyListWords.reading })
    .from(vocabularyListWords)
    .innerJoin(vocabularyLists, eq(vocabularyListWords.listId, vocabularyLists.id))
    .where(and(eq(vocabularyListWords.lemmaId, lemma.id), eq(vocabularyLists.userId, userId)))
    .all();
  /** Lesungen der Grundform aus Listen und Wörterbuch */
  const baseReadings = [...inLists.map((entry) => entry.reading), lemma.reading].filter((reading) => reading !== null);

  /** Ein Wort für sich oder, mit `sentence`, an seiner Stelle im Satz */
  const target = (surface: string, sentence?: { text: string; start: number; end: number }): Target => {
    const inSentence = sentence && readingAt(tokenizer, sentence.text, sentence.start, sentence.end);
    const spoken = inSentence ?? readingAt(tokenizer, surface, 0, surface.length);
    const unit =
      (sentence && tokenizer.tokenize(sentence.text).units.find((entry) => entry.start === sentence.start && entry.end === sentence.end)) ??
      tokenizer.tokenize(surface).units.find((entry) => entry.surface === surface);
    return {
      surface,
      // Bei der Grundform gilt auch, was im Wörterbuch steht: 日本 ist にほん und にっぽん
      readings: [...new Set([...(surface === lemma.baseForm && !sentence ? baseReadings : []), ...(spoken ? [spoken] : []), ...(surface === lemma.baseForm ? baseReadings : [])])],
      dictionaryForm: unit?.dictionaryForm ?? null,
    };
  };

  let expected: Target;
  if (typed.subtitleId !== undefined && typed.positionStart !== undefined) {
    const place = await db
      .select({ text: subtitles.text, start: occurrences.positionStart, end: occurrences.positionEnd, formId: wordForms.id, lemmaId: wordForms.lemmaId })
      .from(occurrences)
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .where(and(eq(occurrences.subtitleId, typed.subtitleId), eq(occurrences.positionStart, typed.positionStart)))
      .get();
    if (!place || (form ? place.formId !== form.id : place.lemmaId !== lemma.id)) return null;
    expected = target(place.text.slice(place.start, place.end), place);
  } else {
    expected = target(form?.surface ?? lemma.baseForm);
  }

  const answer = { answer: expected.surface, reading: KANJI.test(expected.surface) ? (expected.readings[0] ?? null) : null };
  if (matches(tokenizer, typed.text, expected)) return { result: "correct", ...answer };

  const forms = await db.select({ surface: wordForms.surface }).from(wordForms).where(eq(wordForms.lemmaId, lemma.id)).all();
  const others = new Set([lemma.baseForm, ...forms.map((entry) => entry.surface)]);
  others.delete(expected.surface);
  for (const surface of others) if (matches(tokenizer, typed.text, target(surface))) return { result: "form", ...answer };
  return { result: "wrong", ...answer };
}
