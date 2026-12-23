import { createRequire } from "node:module";
import type { ItsFunction, ItsHelpers, WinkMethods } from "wink-nlp";

import type { FuriganaPart, TextAnalyzer, TextUnit } from "../analyzer.js";
import { describeEnglishForm } from "./grammar.js";
import { ENGLISH_FUNCTION_POS, englishWordList } from "./word-list.js";

/** Wortarten von wink-nlp (Universal Dependencies). Was fehlt, ist kein Wort: Satzzeichen, Zahlen in Ziffern, Symbole. */
const POS_MAP: Record<string, string> = {
  NOUN: "NOUN",
  PROPN: "NOUN",
  VERB: "VERB",
  AUX: "VERB",
  ADJ: "ADJ",
  ADV: "ADV",
  INTJ: "INTJ",
  PRON: "PRON",
  DET: "DET",
  ADP: "PREP",
  SCONJ: "CONJ",
  CCONJ: "CONJ",
  NUM: "NUM",
  PART: ENGLISH_FUNCTION_POS,
};

/** Diese Wortarten können Funktionswörter sein. "like" ist als Verb ein Wort zum Lernen, als Präposition nicht. */
const CLOSED_CLASS = new Set(["PRON", "DET", "ADP", "SCONJ", "CCONJ", "PART", "AUX"]);

/** Vorderer Teil verkürzter Verneinungen: ca+n't */
const SHORTENED: Record<string, string> = { ca: "can", wo: "will", sha: "shall", ai: "be" };
/** Umgangssprachlich zusammengezogen, reine Grammatik */
const COLLOQUIAL = new Set(["gonna", "wanna", "gotta", "gimme", "lemme", "kinda", "sorta", "dunno", "outta", "y'all", "oughta", "hafta", "cannot"]);

/** Anreden, die auch großgeschrieben Wörter sind: Yes, Mom. */
const ADDRESSES = new Set(
  "mom mum mommy mummy dad daddy mother father grandma grandpa granny uncle aunt auntie sir madam doctor nurse officer captain professor father sister brother boss".split(" "),
);
/** Vornamen, die am Satzanfang wie ein gewöhnliches Wort aussehen */
const FIRST_NAMES = new Set(
  "mark will rose grace bill frank jack art hope joy faith dawn may june april august summer grant sue pat penny ray chase hunter angel crystal amber ruby lily daisy violet olive robin max chip dean earl duke miles skip miss guy rich drew pierce victor carol harry nick gene rob don jay".split(" "),
);
const TITLES = /^(?:mr|mrs|ms|dr|st|jr|sr)\.?$/;

const CONTRACTION = /^(\p{L}+)(?:'(?:m|re|ve|ll|d|s)|n't)$/iu;

/** Bereitet eine Zeile für die Analyse auf, ohne ihre Länge zu ändern. */
function normalize(text: string): string {
  return text
    .replace(/[’‘ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .split("\n")
    .map((line) => {
      // Ganz in Großbuchstaben (Schilder, Titel, manche Untertitel) hält die Analyse jedes Wort für einen Namen
      if (/\p{Ll}/u.test(line) || (line.match(/\p{Lu}{2,}/gu)?.length ?? 0) < 2) return line;
      const lower = line.toLowerCase().replace(/\bi\b/g, "I").replace(/\p{L}/u, (char) => char.toUpperCase());
      return lower.length === line.length ? lower : line;
    })
    .join("\n");
}

interface WinkToken {
  value: string;
  tag: string;
  lemma: string;
  /** Nächstes Wort, kleingeschrieben */
  next: string | undefined;
  sentenceStart: boolean;
}

export class EnglishTokenizer implements TextAnalyzer {
  readonly language = "en";

  private constructor(
    private readonly nlp: WinkMethods,
    private readonly its: ItsHelpers,
  ) {}

  private static shared: Promise<EnglishTokenizer> | undefined;

  /** Lädt das Sprachmodell beim ersten Mal. Es bleibt danach im Speicher. */
  static create(): Promise<EnglishTokenizer> {
    return (EnglishTokenizer.shared ??= (async () => {
      const require = createRequire(import.meta.url);
      const winkNLP = require("wink-nlp") as typeof import("wink-nlp").default;
      const nlp = winkNLP(require("wink-eng-lite-web-model"), ["sbd", "pos"]);
      return new EnglishTokenizer(nlp, nlp.its);
    })());
  }

  tokenize(text: string): { text: string; units: TextUnit[] } {
    const { its } = this;
    const doc = this.nlp.readDoc(normalize(text));
    const tokens = doc.tokens();
    const values = tokens.out(its.value) as string[];
    const spaces = tokens.out(its.precedingSpaces) as string[];
    const tags = tokens.out(its.pos) as string[];
    const lemmas = tokens.out(its.lemma as ItsFunction<string>) as string[];

    const units: TextUnit[] = [];
    let position = 0;
    let sentenceStart = true;
    for (const [i, value] of values.entries()) {
      const start = position + spaces[i].length;
      position = start + value.length;
      const next = values[i + 1]?.toLowerCase();
      const unit = this.toUnit(text, start, { value, tag: tags[i], lemma: lemmas[i], next, sentenceStart: sentenceStart || spaces[i].includes("\n") });
      if (unit) units.push(unit);
      sentenceStart = /^[.!?…:"-]+$/.test(value) || (sentenceStart && !/\p{L}/u.test(value));
    }
    return { text, units };
  }

  private toUnit(text: string, start: number, token: WinkToken): TextUnit | null {
    const { tag, next } = token;
    let word = token.value.toLowerCase();
    // Reste von Kurzformen ('s, 'll, n't), Anreden wie Mr. und alles ohne Buchstaben
    if (!/^\p{L}[\p{L}'.-]*$/u.test(word) || word === "n't" || TITLES.test(word)) return null;
    const { functionWords, capitalized, pos: listed } = englishWordList();

    const unit = (baseForm: string, pos: string, surface = word): TextUnit => ({
      surface,
      baseForm,
      dictionaryForm: null,
      reading: null,
      pos,
      grammar: describeEnglishForm(surface.toLowerCase(), baseForm.toLowerCase(), pos),
      start,
      end: start + surface.length,
    });
    const functionWord = (baseForm: string, surface = word) =>
      baseForm === "i" ? unit("I", ENGLISH_FUNCTION_POS, "I") : unit(baseForm, ENGLISH_FUNCTION_POS, surface);

    if (COLLOQUIAL.has(word)) return functionWord(word);
    if (next === "n't") return functionWord(SHORTENED[word] ?? token.lemma.toLowerCase(), `${word}n't`);
    // Die Analyse trennt Kurzformen nicht immer: I'm nach einem Ausrufezeichen
    const contraction = CONTRACTION.exec(word);
    if (contraction) {
      word = contraction[1];
      return functionWords.has(word) ? functionWord(word) : null;
    }
    // goin', nothin'
    if (next === "'" && word.endsWith("in") && !listed.has(word)) {
      if (functionWords.has(`${word}g`)) return functionWord(`${word}g`);
      const full = this.nlp.readDoc(`was ${word}g`).tokens().itemAt(1).out(this.its.lemma as ItsFunction<string>);
      return listed.has(full) ? { ...unit(full, "VERB"), grammar: ["ingForm"] } : null;
    }

    let lemma = token.lemma.toLowerCase();
    if (tag === "PROPN") {
      const name = capitalized.get(word) ?? capitalized.get(lemma);
      if (name) return unit(name, "NOUN", name.toLowerCase() === word ? name : token.value);
      // Am Satzanfang hält die Analyse auch gewöhnliche Wörter für Namen: Happy birthday!
      const common = listed.has(word) && (ADDRESSES.has(word) || (token.sentenceStart && !FIRST_NAMES.has(word)));
      // Andere Eigennamen lernt man nicht
      return common ? unit(word, listed.get(word)![0]) : null;
    }
    let pos = POS_MAP[tag];
    if (!pos) return null;
    if (tag === "AUX" || lemma === "be" || word === "not") return functionWord(word === "not" ? word : lemma);
    if (functionWords.has(word) && (CLOSED_CLASS.has(tag) || !listed.has(word))) return functionWord(word);

    // physics ist keine Mehrzahl von physic
    if (CLOSED_CLASS.has(tag) || (!listed.has(lemma) && listed.has(word))) lemma = word;
    const listedPos = listed.get(lemma);
    // Bei kleinen Wörtern ist die Liste genauer als die Analyse: although ist eine Konjunktion, several ein Artikelwort
    if (listedPos && !listedPos.includes(pos) && !["NOUN", "VERB"].includes(pos) && (pos !== "ADJ" || listedPos.includes("DET"))) {
      pos = listedPos.includes("DET") ? "DET" : listedPos[0];
    }
    const original = text.slice(start, start + word.length);
    const name = capitalized.get(lemma);
    if (name && /^\p{Lu}/u.test(original) && !listed.has(lemma)) return unit(name, pos, original);
    // Ganz in Großbuchstaben ist ein unbekanntes Wort meist ein Name oder eine Abkürzung
    if (!listedPos && original.length > 1 && original === original.toUpperCase()) return null;
    return unit(lemma, pos);
  }

  furigana(): FuriganaPart[] {
    return [];
  }
}
