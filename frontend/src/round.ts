import type { ExamTask, NewWord, Rating } from "./api/client";

/**
 * Runde mit neuen Wörtern (backend/src/review/new-word-round.ts): Jedes Wort wird erst gezeigt, dann ist die Bedeutung zu
 * wählen und zuletzt das Wort zu tippen. Dazwischen kommen die anderen dran.
 */
export interface RoundStep {
  /** intro: das Wort kennenlernen */
  kind: "intro" | "meaning" | "gap";
  word: NewWord;
}

/** Folge der Schritte. Dasselbe Wort kommt erst nach mindestens einem anderen wieder, wenn es mehrere sind. */
export function planRound(words: NewWord[]): RoundStep[] {
  return words
    .flatMap((word, index) => {
      // Ohne falsche Antworten zur Auswahl gleich tippen
      const kinds: RoundStep["kind"][] = word.options.length ? ["intro", "meaning", "gap"] : ["intro", "gap"];
      return kinds.map((kind, step) => ({ kind, word, place: index + step * 2 }));
    })
    .sort((a, b) => a.place - b.place)
    .map(({ kind, word }) => ({ kind, word }));
}

/** So viele andere Schritte liegen zwischen einem Fehler und dem nächsten Versuch */
const RETRY_AFTER = 2;

/** Die Schritte nach einem Fehler: derselbe noch einmal, etwas später, aber vor dem nächsten zu diesem Wort */
export function repeatStep(step: RoundStep, rest: RoundStep[]): RoundStep[] {
  const following = rest.findIndex(({ word }) => word === step.word);
  const place = Math.min(RETRY_AFTER, following < 0 ? rest.length : following);
  return [...rest.slice(0, place), { ...step }, ...rest.slice(place)];
}

/** Aufgabe zu einem Schritt, null beim Kennenlernen. Die Antworten stehen jedes Mal in anderer Reihenfolge. */
export function taskOf({ kind, word: { card, options, answer } }: RoundStep): ExamTask | null {
  if (kind === "intro") return null;
  if (kind === "gap") return { kind, card, options: [], answer: -1 };
  const mixed = options.map((option) => ({ option, place: Math.random() })).sort((a, b) => a.place - b.place).map(({ option }) => option);
  return { kind, card, options: mixed, answer: mixed.indexOf(options[answer]) };
}

/**
 * Bewertung am Ende der Runde. „Good“ hieße, das Wort war schon bekannt, und es käme erst nach Tagen wieder. Mit „Hard“
 * ist es am nächsten Tag dran, nach einem Fehler mit „Again“ schon nach einer Minute.
 */
export const roundRating = (mistake: boolean): Rating => (mistake ? "again" : "hard");
