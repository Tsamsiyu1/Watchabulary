import { createRequire } from "node:module";
import type { NameEntry, Word } from "jmdict-simplified-node";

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
      ...(await exactIds(this.db, "kanji", baseForm)),
      ...(await exactIds(this.db, "kana", baseForm)),
    ]);

    if (ids.size === 0) return null;

    const words = await idsToWords(this.db, [...ids]);
    return pickEntry(words, baseForm, pos, this.languages);
  }

  async close() {
    await this.db.close();
  }

}

/** Nur exakte Treffer: Schlüssel haben das Format `indexes/kanji/<text>-<id>`. */
function exactIds(db: LevelDb, key: "kanji" | "kana", text: string): Promise<string[]> {
  const gte = `indexes/${key}/${text}-`;
  return new Promise((resolve, reject) => {
    const ids: string[] = [];
    db.createValueStream({ gte, lt: `${gte}\uFFFF`, valueAsBuffer: false })
      .on("data", (id: string) => ids.push(id))
      .on("error", reject)
      .on("end", () => resolve(ids));
  });
}

const NAME_TYPES: Record<string, string> = {
  surname: "surname",
  given: "given name",
  fem: "female given name",
  masc: "male given name",
  person: "person",
  place: "place",
  station: "station",
  company: "company",
  organization: "organization",
  product: "product",
  work: "work",
  char: "character",
  group: "group",
};

/** Wählt aus JMnedict-Treffern Lesung und Namen, z. B. "Megure (surname)". */
export function pickNameEntry(entries: NameEntry[], name: string): DictionaryEntry | null {
  const entry = entries[0];
  if (!entry) return null;

  const kanjiMatch = entry.kanji.some((k) => k.text === name);
  const reading = kanjiMatch
    ? (entry.kana.find((k) => k.appliesToKanji.includes("*") || k.appliesToKanji.includes(name))
        ?.text ?? null)
    : null;

  const meanings: DictionaryMeaning[] = [];
  for (const translation of entry.translation) {
    const types = translation.type.map((t) => NAME_TYPES[t] ?? t).join(", ");
    for (const t of translation.translation) {
      const text = types ? `${t.text} (${types})` : t.text;
      if (!meanings.some((m) => m.text === text)) meanings.push({ language: t.lang, text });
    }
  }

  return { jmdictId: `name:${entry.id}`, reading, meanings };
}

/** Namen aus JMnedict, gleicher LevelDB-Aufbau wie JMdict. */
export class JmnedictDictionary implements Dictionary {
  private constructor(private readonly db: LevelDb) {}

  static async open(options: { dbPath: string; jsonPath: string; verbose?: boolean }) {
    const { db } = await setup(options.dbPath, options.jsonPath, options.verbose ?? false);
    return new JmnedictDictionary(db);
  }

  /** Namen sind immer Nomen, für andere Wortarten wird nicht gesucht. */
  async lookup(baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    if (pos !== "NOUN") return null;

    const ids = new Set([
      ...(await exactIds(this.db, "kanji", baseForm)),
      ...(await exactIds(this.db, "kana", baseForm)),
    ]);
    if (ids.size === 0) return null;

    const entries = (await idsToWords(this.db, [...ids])) as unknown as NameEntry[];
    return pickNameEntry(entries, baseForm);
  }

  async close() {
    await this.db.close();
  }
}

/**
 * Fragt mehrere Wörterbücher der Reihe nach, z. B. erst JMdict, dann
 * JMnedict für Namen. Der erste Treffer mit Bedeutungen gewinnt.
 */
export class ChainedDictionary implements Dictionary {
  constructor(private readonly dictionaries: Dictionary[]) {}

  async lookup(baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    let fallback: DictionaryEntry | null = null;
    for (const dictionary of this.dictionaries) {
      const entry = await dictionary.lookup(baseForm, pos);
      if (entry?.meanings.length) return entry;
      fallback ??= entry;
    }
    return fallback;
  }
}
