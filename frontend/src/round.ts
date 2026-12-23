import type { ExamTask, NewWord, Rating, SceneRequest } from "./api/client";
import { sceneOf } from "./scene";

/**
 * Runde mit neuen Wörtern (backend/src/review/new-word-round.ts): Jedes Wort wird erst gezeigt, dann kommen seine
 * Aufgaben: meist die Bedeutung wählen und zuletzt das Wort tippen. Dazwischen kommen die anderen dran.
 */
export interface RoundStep {
  /** intro: das Wort kennenlernen */
  kind: "intro" | ExamTask["kind"];
  word: NewWord;
}

/** Folge der Schritte. Dasselbe Wort kommt erst nach mindestens einem anderen wieder, wenn es mehrere sind. */
export function planRound(words: NewWord[]): RoundStep[] {
  return words
    .flatMap((word, index) => {
      const kinds: RoundStep["kind"][] = ["intro", ...word.tasks.map((task) => task.kind)];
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
export function taskOf({ kind, word: { card, tasks } }: RoundStep): ExamTask | null {
  const task = tasks.find((entry) => entry.kind === kind);
  if (kind === "intro" || !task) return null;
  const { options, answer } = task;
  if (!options.length) return { ...task, card };
  const mixed = options.map((option) => ({ option, place: Math.random() })).sort((a, b) => a.place - b.place).map(({ option }) => option);
  return { kind, card, options: mixed, answer: mixed.indexOf(options[answer]) };
}

/**
 * Bewertung am Ende der Runde. „Good“ hieße, das Wort war schon bekannt, und es käme erst nach Tagen wieder. Mit „Hard“
 * ist es am nächsten Tag dran, nach einem Fehler mit „Again“ schon nach einer Minute.
 */
export const roundRating = (mistake: boolean): Rating => (mistake ? "again" : "hard");

/** Ob zu diesem Schritt eine Szene zu hören ist */
const plays = (kind: RoundStep["kind"]) => ["intro", "listenWord", "listenSentence", "watchWord", "watchSentence"].includes(kind);

/** Szene, die als nächste gebraucht wird, zum Vorausladen */
export const upcomingScene = (steps: { kind: RoundStep["kind"]; card: ExamTask["card"] }[]): SceneRequest | null =>
  sceneOf(steps.find(({ kind }) => plays(kind))?.card.examples[0]);
