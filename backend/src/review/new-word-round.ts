import type { Db } from "../db/index.js";
import { createTask, findDecoys, type ExamOption } from "./exam.js";
import { getNewCards, type ReviewCard, type ReviewScope } from "./review.js";

/**
 * Runde mit neuen Wörtern: Jedes kommt mehrmals dran, erst zum Kennenlernen, dann ist die Bedeutung zu wählen und zuletzt
 * das Wort zu tippen, gemischt mit den anderen. Die Reihenfolge legt das Frontend fest (frontend/src/round.ts).
 *
 * Danach zählt ein Wort wie eine neue Karte, die einmal bewertet wurde (answerCard), alles Weitere macht der Lernplan.
 * Bis dahin ist nichts gespeichert: Wer abbricht, bekommt die übrigen Wörter beim nächsten Mal wieder als neu.
 */

/** So viele Wörter hat eine Runde höchstens */
export const ROUND_WORDS = 5;

export interface NewWord {
  card: ReviewCard;
  /** Bedeutungen zur Auswahl. Leer, wenn es kein anderes Wort gibt, dessen Bedeutung falsch wäre. */
  options: ExamOption[];
  /** Welche davon stimmt */
  answer: number;
}

/** Die nächsten neuen Wörter in der eingestellten Reihenfolge, höchstens so viele, wie heute noch drankommen */
export async function getNewWordRound(db: Db, userId: number, scope: ReviewScope): Promise<NewWord[]> {
  const { cards, waiting } = await getNewCards(db, userId, scope, ROUND_WORDS);
  if (!cards.length) return [];
  // Am Anfang ist noch kaum etwas geübt, dann kommen die falschen Antworten auch aus den neuen Wörtern
  const decoys = await findDecoys(db, userId, scope.mode, [...cards.map((card) => card.progressId), ...waiting]);
  return cards.map((card) => {
    const { options, answer } = createTask("meaning", card, decoys);
    return { card, options, answer };
  });
}
