import { DEFAULT_LEARNING_LANGUAGE, type LearningLanguage } from "../../languages.js";

export interface Furigana {
  /** Wort in Kanji, z. B. 目暮 */
  base: string;
  /** Lesung, z. B. めぐれ */
  reading: string;
}

export interface CleanedSubtitle {
  text: string;
  furigana: Furigana[];
}

/**
 * Furigana stehen direkt hinter `</rb>` als Hiragana, ohne Trennzeichen.
 * Die Lesung endet daher am ersten Nicht-Hiragana-Zeichen (z. B. 警部, コナン).
 * Leerzeichen innerhalb einer Lesung sind bei Namen üblich (くどう しんいち).
 */
const HIRAGANA = "[\\p{Script=Hiragana}ー]";
const RUBY_WITH_READING = new RegExp(`<rb>(.*?)</rb>\\s*(${HIRAGANA}+(?:[ 　]${HIRAGANA}+)*)`, "gu");

/** Partikel, mit denen eine Namenslesung praktisch nie endet. */
const TRAILING_PARTICLES = ["は", "を"];

/**
 * Bereinigt einen Untertitel für die Analyse:
 * - Furigana im Format `<rb>目暮</rb>めぐれ` werden entfernt, die Lesung wird gemerkt
 * - HTML-Tags (`<i>`, `<font>`) und ASS-Overrides (`{\an8}`) fliegen raus
 * - Sprecher-Angaben in Klammern am Zeilenanfang, z. B. `（主人）`, werden entfernt
 * - in englischen Untertiteln auch Geräusche und Sprecher für Gehörlose, z. B. `[door opens]` und `JOHN:`
 * - Zeilen, die nur aus Musik-Symbolen bestehen (`♪〜`), werden verworfen
 */
export function cleanSubtitleText(raw: string, language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE): CleanedSubtitle {
  const furigana: Furigana[] = [];

  let text = raw.replace(RUBY_WITH_READING, (_, base: string, rawReading: string) => {
    let reading = rawReading;
    let rest = "";

    // Hängt direkt ein Partikel dran (<rb>目暮</rb>めぐれは), gehört es zum Text.
    const last = reading.at(-1)!;
    if (TRAILING_PARTICLES.includes(last) && reading.length > [...base].length) {
      reading = reading.slice(0, -1);
      rest = last;
    }

    furigana.push({ base, reading: reading.replace(/[ 　]/g, "") });
    return base + rest;
  });

  text = text
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\{\\[^}]*\}/g, "");

  if (language === "en") text = withoutSoundNotes(text);

  const lines = text
    .split("\n")
    .map((line) =>
      line
        // Sprecher am Zeilenanfang: （主人） oder (主人)
        .replace(/^\s*[（(][^）)]{1,20}[）)]\s*/u, "")
        .trim(),
    )
    .filter((line) => line && !isNoiseLine(line));

  return { text: lines.join("\n"), furigana };
}

/** Untertitel für Gehörlose: [door opens], (sighs), JOHN: oder MAN 2: am Zeilenanfang */
function withoutSoundNotes(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/^(\s*[-–—]?\s*)\p{Lu}[\p{Lu}\d .'#&-]{1,30}:(?=\s|$)/gmu, "$1")
    .replace(/^\s*[-–—]?\s*:?\s*$/gm, "")
    .replace(/[^\S\n]{2,}/g, " ");
}

/** Zeilen ohne Lerninhalt, z. B. nur Musiknoten, Striche oder Satzzeichen. */
export function isNoiseLine(line: string): boolean {
  return !/[\p{L}\p{N}]/u.test(line.replace(/[♪♫〜～]/g, ""));
}
