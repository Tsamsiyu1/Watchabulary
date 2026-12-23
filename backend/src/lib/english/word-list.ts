import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Wortliste mit CEFR-Stufen, Herkunft siehe resources/README.md */
export const CEFR_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../resources/cefr.csv");

/** Wortart der Wörter, die fast nur Grammatik sind (the, of, is) und deshalb nicht gelernt werden */
export const ENGLISH_FUNCTION_POS = "FUNCTION";

export interface EnglishWordList {
  /** Einfache Artikel, Pronomen, Präpositionen und Hilfsverben */
  functionWords: Set<string>;
  /** Wörter mit großem Anfangsbuchstaben, z. B. monday → Monday */
  capitalized: Map<string, string>;
  /** Wortarten zu jedem Wort der Liste */
  pos: Map<string, string[]>;
}

/** Fehlen in der Wortliste, gehören aber zum Wortschatz */
const MORE_CAPITALIZED =
  "English German French Spanish Italian Russian Japanese Chinese American British European African Asian Irish Scottish Christmas Easter Halloween Thanksgiving God Bible".split(" ");

let list: EnglishWordList | undefined;

export function englishWordList(): EnglishWordList {
  if (list) return list;
  list = { functionWords: new Set(["not"]), capitalized: new Map(MORE_CAPITALIZED.map((word) => [word.toLowerCase(), word])), pos: new Map() };
  for (const line of readFileSync(CEFR_FILE, "utf8").trim().split(/\r?\n/).slice(1)) {
    const [word, pos] = line.split(",");
    if (pos === ENGLISH_FUNCTION_POS) list.functionWords.add(word.toLowerCase());
    else if (/^\p{Lu}/u.test(word)) list.capitalized.set(word.toLowerCase(), word);
    if (pos !== ENGLISH_FUNCTION_POS) list.pos.set(word, [...(list.pos.get(word) ?? []), pos]);
  }
  return list;
}
