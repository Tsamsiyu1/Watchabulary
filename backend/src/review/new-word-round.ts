import type { Db } from "../db/index.js";
import type { ExamTaskType } from "../db/schema.js";
import { getExamTasks } from "../users/settings.js";
import { createBodies, findDecoys, sentenceKinds, typedKinds, type ExamKind, type ListeningOptions, type TaskBody } from "./exam.js";
import { getNewCards, type ReviewCard, type ReviewScope } from "./review.js";

/**
 * Runde mit neuen Wörtern: Erst lernt man alle kennen, dann ist zu jedem die Bedeutung zu wählen und zuletzt das Wort zu
 * tippen. Welche Aufgaben es sind, hängt von den gewünschten Lernmethoden ab. Die
 * Reihenfolge legt das Frontend fest (frontend/src/round.ts).
 *
 * Danach zählt ein Wort wie eine neue Karte, die einmal bewertet wurde (answerCard), alles Weitere macht der Lernplan.
 * Bis dahin ist nichts gespeichert: Wer abbricht, bekommt die übrigen Wörter beim nächsten Mal wieder als neu.
 */

/** So viele Wörter hat eine Runde höchstens, kleine Häppchen lassen sich besser merken */
export const ROUND_WORDS = 3;

export interface NewWord {
  card: ReviewCard;
  /** Aufgaben nach dem Kennenlernen, mindestens eine: erst wählen, dann tippen, soweit gewünscht und möglich */
  tasks: TaskBody[];
}

/** Gewünschte Aufgaben für das Wort an dieser Stelle. Versetzt, damit möglichst nicht beide mit einer Szene sind. */
function kindsAt(types: ExamTaskType[], index: number): { choose: ExamKind[]; type: ExamKind[] } {
  const rotate = (kinds: ExamKind[], by: number) => kinds.map((_, i) => kinds[(i + by) % kinds.length]);
  const choices: ExamKind[] = [...(types.includes("choice") ? (["meaning"] as const) : []), ...sentenceKinds(types)];
  const typed = typedKinds(types);
  return { choose: rotate(choices, index), type: rotate(typed, index + 1) };
}

/** Die nächsten neuen Wörter in der eingestellten Reihenfolge, höchstens so viele, wie heute noch drankommen */
export async function getNewWordRound(db: Db, userId: number, scope: ReviewScope, listening: ListeningOptions = {}): Promise<NewWord[]> {
  const { cards: next, waiting } = await getNewCards(db, userId, scope, ROUND_WORDS + 2);
  // Sind es noch genau 4, dann lieber zweimal 2, damit am Ende kein Wort allein drankommt
  const cards = next.slice(0, next.length === ROUND_WORDS + 1 ? ROUND_WORDS - 1 : ROUND_WORDS);
  if (!cards.length) return [];
  // Am Anfang ist noch kaum etwas geübt, dann kommen die falschen Antworten auch aus den neuen Wörtern
  const decoys = await findDecoys(db, userId, scope.mode, [...next.map((card) => card.progressId), ...waiting]);
  const types = await getExamTasks(db, userId);
  const wanted = cards.map((_, index) => kindsAt(types, index));
  const chosen = await createBodies(
    // Wird nichts getippt, muss es wenigstens eine Aufgabe zum Auswählen geben, zur Not ein Lückentext
    cards.map((card, index) => ({ card, kinds: wanted[index].type.length ? wanted[index].choose : [...new Set<ExamKind>([...wanted[index].choose, "meaning", "gap"])] })),
    decoys,
    listening,
  );
  const typed = await createBodies(cards.map((card, index) => ({ card, kinds: wanted[index].type.length ? [...new Set<ExamKind>([...wanted[index].type, "gap"])] : [] })), decoys, listening);
  return cards.map((card, index) => ({ card, tasks: [chosen[index], typed[index]].filter((body) => body !== null) }));
}
