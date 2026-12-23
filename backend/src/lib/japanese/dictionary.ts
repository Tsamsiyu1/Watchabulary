import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import type { NameEntry, Word } from "jmdict-simplified-node";

import { buildIndexFromFile } from "../../dictionary/build-index.js";
import { JLPT_FILE } from "../../vocabulary/jlpt.js";
import { isPotentialOf } from "./tokenize.js";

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
  /** null bei Wörterbüchern anderer Sprachen, die keine Nummern haben */
  jmdictId: string | null;
  reading: string | null;
  meanings: DictionaryMeaning[];
  /** Wortart des Eintrags, falls das Wörterbuch sie kennt */
  pos?: string;
}

/** Was die Textanalyse über das Wort weiß. Entscheidet bei gleich geschriebenen oder gleich klingenden Wörtern. */
export interface WordHint {
  /** Übliche Schreibung, z. B. 居る zu いる */
  dictionaryForm?: string | null;
  /** Lesung bei Kanji, z. B. まえ zu 前 (nicht ぜん) */
  reading?: string | null;
}

/** Schnittstelle, damit Import und Tests nicht direkt an JMdict hängen. */
export interface Dictionary {
  lookup(baseForm: string, pos: string, hint?: WordHint): Promise<DictionaryEntry | null>;
  /** Ein bestimmter Eintrag, so wie ihn `lookup` liefern würde */
  entry?(id: string, baseForm: string, pos: string): Promise<DictionaryEntry | null>;
}

/**
 * Prüft, ob eine JMdict-Wortart (z. B. "v5k", "adj-i") zu einer
 * Tokenizer-Wortart (z. B. "VERB", "ADJ") passt.
 */
export function matchesWordClass(jmdictPos: string, wordClass: string): boolean {
  switch (wordClass) {
    case "VERB":
      // v1, v5k, v5r-i, vk, vs, vs-i, vz, ... (vt/vi stehen nur bei Verben)
      // Alleinstehende Hilfsverben (だ, です, た) führt der Tokenizer als Verb
      return /^v/.test(jmdictPos) || jmdictPos === "cop" || jmdictPos === "aux-v";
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

const WORD_CLASSES = ["INTJ", "PRON", "NUM", "NOUN", "VERB", "DET", "ADJ", "ADV", "CONJ", "SUFFIX", "PREFIX"];

/** Wortart der ersten Bedeutung, für die es eine passende gibt */
function wordClassOf(word: Word): string | undefined {
  for (const pos of word.sense.flatMap((sense) => sense.partOfSpeech as string[])) {
    const found = WORD_CLASSES.find((wordClass) => matchesWordClass(pos, wordClass));
    if (found) return found;
  }
}

const KANJI = /\p{Script=Han}/u;
/** Einträge der JLPT-Listen: bei sonst gleichen Treffern das Wort, das man lernt */
let jlptIds: Set<string> | undefined;
const isJlptWord = (id: string) =>
  (jlptIds ??= new Set(readFileSync(JLPT_FILE, "utf8").split(/\r?\n/).slice(1).map((line) => line.split(",")[0]))).has(id);

/**
 * Wie gut ein Eintrag passt, wichtigstes zuerst: Schreibung bzw. Lesung laut Textanalyse,
 * Wortart, häufig, meist in Kana geschrieben (nur bei Kana), JLPT-Wort.
 */
function rank(word: Word, baseForm: string, pos: string, hint?: WordHint): number {
  const { dictionaryForm, reading } = hint ?? {};
  const kana = !KANJI.test(baseForm);
  const sounds = !kana && Boolean(reading) && word.kana.some((k) => k.text === reading);
  // Steht im Text schon Kanji, zählt diese Schreibung: 撃つ ist nicht 打つ
  const spelling = kana && Boolean(dictionaryForm && KANJI.test(dictionaryForm) && word.kanji.some((k) => k.text === dictionaryForm));
  const wordClass = word.sense.some((sense) => sense.partOfSpeech.some((p) => matchesWordClass(p, pos)));
  const common = [...word.kanji, ...word.kana].some((k) => k.text === baseForm && k.common);
  const usuallyKana = kana && (word.kanji.length === 0 || word.sense[0]?.misc?.includes("uk"));
  return [spelling || sounds, wordClass, common, usuallyKana, isJlptWord(word.id)].reduce((sum, yes) => sum * 2 + (yes ? 1 : 0), 0);
}

/** Wählt aus den exakten Treffern den passendsten Eintrag aus. */
export function pickEntry(
  words: Word[],
  baseForm: string,
  pos: string,
  languages: readonly string[],
  hint?: WordHint,
): DictionaryEntry | null {
  if (words.length === 0) return null;

  const score = (word: Word) => rank(word, baseForm, pos, hint);
  const word = words.reduce((best, next) => (score(next) > score(best) ? next : best));
  const matchesPos = word.sense.some((sense) => sense.partOfSpeech.some((p) => matchesWordClass(p, pos)));

  const kanjiMatch = word.kanji.some((k) => k.text === baseForm);
  const reading = kanjiMatch
    ? (word.kana.find((k) => k.appliesToKanji.includes("*") || k.appliesToKanji.includes(baseForm))
        ?.text ?? word.kana[0]?.text ?? null)
    : null;

  const relevantSenses = word.sense.filter(
    (sense) =>
      sense.partOfSpeech.length === 0 ||
      !matchesPos ||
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

  return { jmdictId: word.id, reading, meanings, pos: wordClassOf(word) };
}

type LevelDb = Awaited<ReturnType<typeof setup>>["db"];

async function openIndex({ dbPath, jsonPath, verbose }: { dbPath: string; jsonPath: string; verbose?: boolean }): Promise<LevelDb> {
  if (!existsSync(dbPath)) {
    if (verbose) console.log(`Preparing dictionary ${jsonPath} …`);
    await buildIndexFromFile(dbPath, jsonPath);
  }
  return (await setup(dbPath)).db;
}

/** Wörterbuch auf Basis von jmdict-simplified (LevelDB-Index). */
export class JmdictDictionary implements Dictionary {
  private constructor(
    private readonly db: LevelDb,
    private readonly languages: readonly string[],
  ) {}

  /**
   * Öffnet den JMdict-Index. Beim ersten Start wird er aus der
   * JSON-Datei aufgebaut.
   */
  static async open(options: {
    dbPath: string;
    jsonPath: string;
    languages: readonly string[];
    verbose?: boolean;
  }): Promise<JmdictDictionary> {
    const db = await openIndex(options);
    return new JmdictDictionary(db, options.languages);
  }

  async lookup(baseForm: string, pos: string, hint?: WordHint): Promise<DictionaryEntry | null> {
    const words = await this.find(baseForm);
    if (words.length) return pickEntry(words, baseForm, pos, this.languages, hint);

    // 待てる steht nicht im Wörterbuch, 待つ schon
    const { dictionaryForm } = hint ?? {};
    if (pos !== "VERB" || !dictionaryForm || !isPotentialOf(baseForm, dictionaryForm)) return null;
    const verb = pickEntry(await this.find(dictionaryForm), dictionaryForm, pos, this.languages);
    const meanings = verb?.meanings.flatMap(({ language, text }) =>
      language === "eng" && /^to (?!be )/.test(text) ? [{ language, text: text.replace(/^to /, "to be able to ") }] : [],
    );
    return verb && meanings?.length ? { jmdictId: `potential:${verb.jmdictId}`, reading: null, meanings } : null;
  }

  async entry(id: string, baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    if (!/^\d+$/.test(id)) return null;
    const words = await idsToWords(this.db, [id]).catch(() => []);
    return pickEntry(words.filter(Boolean), baseForm, pos, this.languages);
  }

  private async find(text: string): Promise<Word[]> {
    const ids = new Set([...(await exactIds(this.db, "kanji", text)), ...(await exactIds(this.db, "kana", text))]);
    return ids.size ? idsToWords(this.db, [...ids]) : [];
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
    const db = await openIndex(options);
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

  async lookup(baseForm: string, pos: string, hint?: WordHint): Promise<DictionaryEntry | null> {
    let fallback: DictionaryEntry | null = null;
    for (const dictionary of this.dictionaries) {
      const entry = await dictionary.lookup(baseForm, pos, hint);
      if (entry?.meanings.length) return entry;
      fallback ??= entry;
    }
    return fallback;
  }

  async entry(id: string, baseForm: string, pos: string): Promise<DictionaryEntry | null> {
    for (const dictionary of this.dictionaries) {
      const entry = await dictionary.entry?.(id, baseForm, pos);
      if (entry) return entry;
    }
    return null;
  }
}
