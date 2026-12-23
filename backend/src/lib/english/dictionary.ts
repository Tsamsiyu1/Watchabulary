import Database from "better-sqlite3";

import type { Dictionary, DictionaryEntry } from "../japanese/dictionary.js";

/** Trennt in WikDict die Übersetzungen einer Zeile */
const SEPARATOR = " | ";
/** Mehr passt nicht auf eine Lernkarte, dahinter stehen meist seltene Bedeutungen */
const MAX_MEANINGS = 8;

/** Wortart im Eintrag von WikDict, z. B. eng/run__Verb__1, je Wortart der Textanalyse */
const WORD_CLASSES: Record<string, RegExp> = {
  NOUN: /noun/i,
  VERB: /verb(?!ial)/i,
  ADJ: /adjective/i,
  ADV: /adverb/i,
  INTJ: /interjection|phrase/i,
  PRON: /pronoun/i,
  DET: /determiner|article|pronoun|adjective/i,
  PREP: /preposition/i,
  CONJ: /conjunction/i,
  NUM: /numeral|number|cardinal/i,
};

const isWordClass = (lexentry: string, pos: string): boolean => {
  const name = /__(.+?)__\d+$/.exec(lexentry)?.[1] ?? "";
  // "Adverb" enthält "verb", "Pronoun" enthält "noun"
  if (pos === "VERB" && /adverb/i.test(name)) return false;
  if (pos === "NOUN" && /pronoun/i.test(name)) return false;
  return WORD_CLASSES[pos]?.test(name) ?? false;
};

/** Britische und amerikanische Endungen, in Wiktionary steht oft nur unter einer davon eine Übersetzung */
const SPELLINGS: [RegExp, string][] = [
  [/our$/, "or"],
  [/or$/, "our"],
  [/([iy])se$/, "$1ze"],
  [/([iy])ze$/, "$1se"],
  [/tre$/, "ter"],
  [/ter$/, "tre"],
  [/ogue$/, "og"],
  [/og$/, "ogue"],
];

const casesOf = (word: string): string[] => [...new Set([word, word.toLowerCase(), word.charAt(0).toUpperCase() + word.slice(1)])];

const otherSpellings = (word: string): string[] => {
  const lower = word.toLowerCase();
  return SPELLINGS.filter(([ending]) => ending.test(lower)).map(([ending, replacement]) => lower.replace(ending, replacement));
};

interface Row {
  lexentry: string | null;
  translations: string | null;
}

const split = (rows: Row[]): string[] => [
  ...new Set(rows.flatMap((row) => row.translations?.split(SEPARATOR) ?? []).map((text) => text.trim()).filter(Boolean)),
];

/** Englisch-deutsches Wörterbuch von WikDict (aus Wiktionary), eine SQLite-Datei. */
export class WikdictDictionary implements Dictionary {
  private readonly bySense: Database.Statement<[string], Row>;
  private readonly simple: Database.Statement<[string], Row>;

  private constructor(private readonly sqlite: Database.Database) {
    this.bySense = sqlite.prepare(
      `SELECT lexentry, trans_list AS translations FROM translation
       WHERE written_rep = ? AND trans_list IS NOT NULL ORDER BY coalesce(score, 0) DESC, sense_num`,
    );
    this.simple = sqlite.prepare("SELECT NULL AS lexentry, trans_list AS translations FROM simple_translation WHERE written_rep = ?");
  }

  static open(path: string): WikdictDictionary {
    const sqlite = new Database(path, { readonly: true, fileMustExist: true });
    try {
      return new WikdictDictionary(sqlite);
    } catch (error) {
      sqlite.close();
      throw error;
    }
  }

  async lookup(baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    const own = casesOf(baseForm);
    const other = otherSpellings(baseForm);
    // Zu "colour" steht nur "Couleur" ohne Wortart da, die richtigen Übersetzungen stehen unter "color".
    // Passt die Wortart nirgends, hilft die Übersetzung einer anderen immer noch weiter.
    const texts =
      this.first(own, (word) => this.ofWordClass(word, pos)) ??
      this.first(other, (word) => this.ofWordClass(word, pos)) ??
      this.first([...own, ...other], (word) => this.common(word));
    return texts && { jmdictId: null, reading: null, meanings: texts.slice(0, MAX_MEANINGS).map((text) => ({ language: "ger", text })) };
  }

  private first(words: string[], find: (word: string) => string[]): string[] | null {
    for (const word of words) {
      const texts = find(word);
      if (texts.length > 0) return texts;
    }
    return null;
  }

  /** Übersetzungen einer Wortart, die gebräuchlichsten zuerst */
  private ofWordClass(word: string, pos: string): string[] {
    const texts = split(this.bySense.all(word).filter((row) => isWordClass(row.lexentry ?? "", pos)));
    if (texts.length < 2) return texts;
    // Die Kurzfassung ist nach Gebräuchlichkeit sortiert, mischt aber die Wortarten
    const common = this.common(word).filter((text) => texts.includes(text));
    return [...new Set([...common, ...texts])];
  }

  private common(word: string): string[] {
    return split(this.simple.all(word));
  }

  async close() {
    this.sqlite.close();
  }
}
