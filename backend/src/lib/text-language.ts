import type { LearningLanguage } from "../languages.js";

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const LATIN = /\p{Script=Latin}/gu;
const LETTER = /\p{L}/gu;

/**
 * Kann die Zeile in dieser Sprache sein? Zeilen in anderer Schrift (z. B. Übersetzungen in zweisprachigen
 * Untertiteln) überspringt der Import. Deutsch und Englisch lassen sich an einer Zeile nicht unterscheiden, dafür
 * gibt es `isWrittenIn`.
 */
export function isLineIn(language: LearningLanguage, line: string): boolean {
  if (language === "ja") return JAPANESE.test(line);
  const letters = line.match(LETTER)?.length ?? 0;
  return letters > 0 && (line.match(LATIN)?.length ?? 0) > letters / 2;
}

/** Häufige englische Wörter, die es so in anderen Sprachen kaum gibt */
const COMMON_ENGLISH = new Set(
  "the you and of to is it that what this i my are have not with for don't i'm it's he she we they your be do know".split(" "),
);
/** In englischem Text ist gut jedes vierte Wort eins davon, in deutschem oder spanischem fast keins */
const MIN_SHARE = 0.1;

/** Ist der ganze Text in dieser Sprache geschrieben? */
export function isWrittenIn(language: LearningLanguage, lines: readonly string[]): boolean {
  // Nur Kanji gibt es auch in chinesischen Texten
  if (language === "ja") return lines.some((line) => KANA.test(line));
  if (!isLineIn(language, lines.join("\n"))) return false;
  let words = 0;
  let common = 0;
  for (const line of lines) {
    for (const word of line.toLowerCase().replaceAll("’", "'").match(/[\p{L}']+/gu) ?? []) {
      words++;
      if (COMMON_ENGLISH.has(word)) common++;
    }
  }
  // Wenige Wörter sagen nichts aus, dann genügt die Schrift
  return words > 0 && (words < 20 || common / words >= MIN_SHARE);
}
