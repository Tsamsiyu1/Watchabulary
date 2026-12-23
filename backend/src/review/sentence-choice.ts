import type { ReviewExample } from "./review.js";

/** Ein Satz und seine Übersetzung */
export interface SentencePair {
  text: string;
  sentence: string;
}

/** Woher die übersetzten Sätze für das Hörverständnis kommen (translation/line-translator.ts) */
export interface SentenceSource {
  /** Schon gespeicherte Übersetzungen, je Untertitelzeile */
  saved(subtitleIds: number[]): Promise<Map<number, string>>;
  /** Neu übersetzen, null, wenn das nicht geht oder zu lange dauert */
  translate(example: Pick<ReviewExample, "subtitleId" | "text" | "positionStart" | "positionEnd">): Promise<string | null>;
  /** Zufällige andere Sätze aus Titeln, die der Nutzer sehen darf */
  others(limit: number): Promise<SentencePair[]>;
}

/** Ab diesem Anteil gemeinsamer Wörter könnten beide Übersetzungen stimmen */
const SAME_WORDS = 0.6;
/** Aus so vielen etwa gleich langen Sätzen wird gewählt */
const CANDIDATES = 12;

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const lettersOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Heißen beide Sätze womöglich dasselbe? Dann wäre die falsche Antwort auch richtig. */
export function isSimilar(a: SentencePair, b: SentencePair): boolean {
  const [textA, textB] = [lettersOf(a.text), lettersOf(b.text)];
  if (textA.includes(textB) || textB.includes(textA)) return true;
  const [wordsA, wordsB] = [wordsOf(a.sentence), wordsOf(b.sentence)];
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  return shared >= Math.min(wordsA.size, wordsB.size) * SAME_WORDS;
}

/** Bis zu `count` falsche Übersetzungen, etwa so lang wie die richtige, damit die Länge nichts verrät */
export function pickSentences(right: SentencePair, pool: SentencePair[], count: number): string[] {
  const distance = ({ sentence }: SentencePair) => Math.abs(sentence.length - right.sentence.length);
  const picked: SentencePair[] = [];
  const near = pool.filter((entry) => !isSimilar(entry, right)).map((entry, place) => ({ entry, place })).sort((a, b) => distance(a.entry) - distance(b.entry));
  // Unter den ähnlich langen entscheidet die zufällige Reihenfolge von `pool`
  const candidates = [...near.slice(0, CANDIDATES).sort((a, b) => a.place - b.place), ...near.slice(CANDIDATES)];
  for (const { entry } of candidates) {
    if (picked.length === count) break;
    if (!picked.some((other) => isSimilar(entry, other))) picked.push(entry);
  }
  return picked.map(({ sentence }) => sentence);
}
