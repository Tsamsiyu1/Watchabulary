import { createRequire } from "node:module";
import type { Word } from "jmdict-simplified-node";

// Das Paket ist CommonJS und liefert neben index.js auch die rohe index.ts aus.
// tsx würde sonst die .ts-Datei laden, daher explizit die gebaute index.js.
const { idsToWords, setup } = createRequire(import.meta.url)(
  "jmdict-simplified-node/index.js",
) as typeof import("jmdict-simplified-node");

export interface DictionaryMeaning {
  /** JMdict-Sprachcode, z. B. "ger" oder "eng" */
  language: string;
  text: string;
}

export interface DictionaryEntry {
  jmdictId: string;
  reading: string | null;
  meanings: DictionaryMeaning[];
}

/** Schnittstelle, damit Import und Tests nicht direkt an JMdict hängen. */
export interface Dictionary {
  lookup(baseForm: string, pos: string): Promise<DictionaryEntry | null>;
}

/**
 * Prüft, ob eine JMdict-Wortart (z. B. "v5k", "adj-i") zu einer
 * Tokenizer-Wortart (z. B. "VERB", "ADJ") passt.
 */
export function matchesWordClass(jmdictPos: string, wordClass: string): boolean {
  switch (wordClass) {
    case "VERB":
      // v1, v5k, v5r-i, vk, vs, vs-i, vz, ... (vt/vi stehen nur bei Verben)
      return /^v/.test(jmdictPos);
    case "ADJ":
      return jmdictPos.startsWith("adj") && jmdictPos !== "adj-pn";
    case "DET":
      return jmdictPos === "adj-pn";
    case "NOUN":
      return jmdictPos.startsWith("n") || jmdictPos === "ctr" || jmdictPos === "exp";
    case "PRON":
      return jmdictPos === "pn";
    case "ADV":
      return jmdictPos.startsWith("adv");
    case "PARTICLE":
      return jmdictPos === "prt";
    case "AUX":
      return jmdictPos.startsWith("aux");
    case "CONJ":
      return jmdictPos === "conj";
    case "INTJ":
      return jmdictPos === "int";
    case "PREFIX":
      return jmdictPos === "pref";
    case "SUFFIX":
      return jmdictPos === "suf" || jmdictPos === "n-suf" || jmdictPos === "ctr";
    default:
      return false;
  }
}

/**
 * Wählt aus den exakten Treffern den passendsten Eintrag aus:
 * zuerst nach Wortart, sonst den ersten Treffer.
 */
export function pickEntry(
  words: Word[],
  baseForm: string,
  pos: string,
  languages: readonly string[],
): DictionaryEntry | null {
  if (words.length === 0) return null;

  const byPos = words.filter((word) =>
    word.sense.some((sense) => sense.partOfSpeech.some((p) => matchesWordClass(p, pos))),
  );
  const word = byPos[0] ?? words[0];

  const kanjiMatch = word.kanji.some((k) => k.text === baseForm);
  const reading = kanjiMatch
    ? (word.kana.find((k) => k.appliesToKanji.includes("*") || k.appliesToKanji.includes(baseForm))
        ?.text ?? word.kana[0]?.text ?? null)
    : null;

  const relevantSenses = word.sense.filter(
    (sense) =>
      sense.partOfSpeech.length === 0 ||
      byPos.length === 0 ||
      sense.partOfSpeech.some((p) => matchesWordClass(p, pos)),
  );

  const meanings: DictionaryMeaning[] = [];
  for (const language of languages) {
    for (const sense of relevantSenses) {
      for (const gloss of sense.gloss) {
        if (
          gloss.lang === language &&
          !meanings.some((m) => m.language === language && m.text === gloss.text)
        ) {
          meanings.push({ language, text: gloss.text });
        }
      }
    }
  }

  return { jmdictId: word.id, reading, meanings };
}

type LevelDb = Awaited<ReturnType<typeof setup>>["db"];

/** Wörterbuch auf Basis von jmdict-simplified (LevelDB-Index). */
export class JmdictDictionary implements Dictionary {
  private constructor(
    private readonly db: LevelDb,
    private readonly languages: readonly string[],
  ) {}

  /**
   * Öffnet den JMdict-Index. Beim ersten Start wird er aus der
   * JSON-Datei aufgebaut, das dauert einige Minuten.
   */
  static async open(options: {
    dbPath: string;
    jsonPath: string;
    languages: readonly string[];
    verbose?: boolean;
  }): Promise<JmdictDictionary> {
    const { db } = await setup(options.dbPath, options.jsonPath, options.verbose ?? false);
    return new JmdictDictionary(db, options.languages);
  }

  async lookup(baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    const ids = new Set([
      ...(await this.exactIds("kanji", baseForm)),
      ...(await this.exactIds("kana", baseForm)),
    ]);

    if (ids.size === 0) return null;

    const words = await idsToWords(this.db, [...ids]);
    return pickEntry(words, baseForm, pos, this.languages);
  }

  async close() {
    await this.db.close();
  }

  /** Nur exakte Treffer: Schlüssel haben das Format `indexes/kanji/<text>-<id>`. */
  private exactIds(key: "kanji" | "kana", text: string): Promise<string[]> {
    const gte = `indexes/${key}/${text}-`;
    return new Promise((resolve, reject) => {
      const ids: string[] = [];
      this.db
        .createValueStream({ gte, lt: `${gte}\uFFFF`, valueAsBuffer: false })
        .on("data", (id: string) => ids.push(id))
        .on("error", reject)
        .on("end", () => resolve(ids));
    });
  }
}
