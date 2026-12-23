import type { LearningLanguage } from "../languages.js";

/** Eine Lerneinheit: eine Grundform plus ihre konkrete Form im Text. */
export interface TextUnit {
  /** Form im Text, z. B. 食べました oder gave */
  surface: string;
  /** Grundform, z. B. 食べる oder give */
  baseForm: string;
  /** Übliche Schreibung laut Analyse, z. B. 居る zu いる, null ohne Abweichung */
  dictionaryForm: string | null;
  /** Lesung der Grundform in Hiragana, null ohne Kanji */
  reading: string | null;
  pos: string;
  /** Grammatik der Form, z. B. ["polite", "past"] */
  grammar: string[];
  /** UTF-16-Offsets in `text` */
  start: number;
  end: number;
}

/** Lesung über einem Textstück mit Kanji */
export interface FuriganaPart {
  /** UTF-16-Offsets im Text */
  start: number;
  end: number;
  /** Lesung in Hiragana, samt der Kana im Textstück: 食べ → たべ */
  reading: string;
}

/** Zerlegt Text einer Sprache in Wörter. Je Lernsprache gibt es eine Umsetzung. */
export interface TextAnalyzer {
  readonly language: LearningLanguage;
  /** `text` ist der unveränderte Text, auf den sich `start` und `end` beziehen */
  tokenize(text: string): { text: string; units: TextUnit[] };
  /** Lesungen über Kanji, in anderen Sprachen leer */
  furigana(text: string): FuriganaPart[];
}
