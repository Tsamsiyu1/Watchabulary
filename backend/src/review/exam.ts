import { randomInt } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, ne, or } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmaMeanings, lemmas, wordForms, type ExamTaskType } from "../db/schema.js";
import { pickMeanings } from "../languages.js";
import { inLearningLanguage } from "../users/access.js";
import { getExamTasks, getNativeLanguage } from "../users/settings.js";
import { isEnglish } from "../vocabulary/episode-vocabulary.js";
import { formMeanings } from "../vocabulary/form-meaning.js";
import { cardStateOf, lemmaOf, targetIsLearnable } from "../vocabulary/learnable.js";
import { answerCard, brushUpFilter, describeCards, EXAM_MIN_WORDS, examFilter, ratings, type ReviewCard, type ReviewScope } from "./review.js";

/**
 * Prüfung über Wörter, deren Lernschritte geschafft sind. Jedes kommt einmal dran, die zuletzt geübten zuerst.
 *
 * Gewusst: Der Lernplan bleibt, wie er ist, und das Wort kommt in keine weitere Prüfung. Nicht gewusst: wie „Again“ im
 * Trainer, das Wort geht zurück in die Lernschritte und danach wieder in eine Prüfung.
 *
 * Dazu das Auffrischen: dieselben Aufgaben, aber jederzeit und beliebig oft, auch über Wörter, die schon geprüft sind.
 * Gewusst ändert am Lernplan nichts, nicht gewusst zählt wie in der Prüfung.
 */

/** So viele Wörter haben eine Prüfung und eine Runde Auffrischen höchstens */
export const EXAM_MAX_WORDS = 20;
const OPTIONS = 4;
/** So viele andere begonnene Wörter stehen als falsche Antworten zur Auswahl */
const DECOYS = 200;

/** gap: das fehlende Wort tippen, meaning: die Bedeutung des Worts wählen, word: das fehlende Wort wählen */
export type ExamKind = "gap" | "meaning" | "word";

export interface ExamOption {
  text: string;
  /** Lesung, null bei Bedeutungen und gebeugten Formen */
  reading: string | null;
}

export interface ExamTask {
  kind: ExamKind;
  card: ReviewCard;
  /** Zur Auswahl, leer beim Tippen */
  options: ExamOption[];
  /** Welche davon stimmt */
  answer: number;
}

/** Folge der Aufgaben, je nachdem, was der Nutzer möchte. Mit beidem wird die Hälfte getippt. */
function kindsFor(types: ExamTaskType[]): ExamKind[] {
  if (!types.includes("choice")) return ["gap"];
  return types.includes("gap") ? ["gap", "meaning", "gap", "word"] : ["meaning", "word"];
}

interface Decoy {
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  meanings: string[];
  /** Auch die der Grundform, für den Vergleich */
  allMeanings: string[];
}

function shuffle<T>(list: readonly T[]): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const meaningText = (meanings: string[]) => meanings.slice(0, 3).join(", ");
const comparable = (meaning: string) => meaning.toLowerCase().trim();

/** Andere Wörter, die der Nutzer schon geübt hat, dazu die Karten aus `more` */
export async function findDecoys(db: Db, userId: number, mode: ReviewScope["mode"], more: number[] = []): Promise<Decoy[]> {
  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const rows = await db
    .select({ lemma: lemmas, form: wordForms })
    .from(learningProgress)
    .leftJoin(wordForms, eq(wordForms.id, learningProgress.formId))
    .innerJoin(lemmas, eq(lemmas.id, mode === "form" ? wordForms.lemmaId : learningProgress.lemmaId))
    .where(
      and(
        eq(learningProgress.userId, userId),
        ne(learningProgress.status, "ignored"),
        or(isNotNull(learningProgress.card), inArray(learningProgress.id, more)),
        isNotNull(target),
        targetIsLearnable(mode, target, userId),
        inLearningLanguage(userId, lemmaOf(mode, target)),
      ),
    )
    .orderBy(desc(learningProgress.lastSeenAt), asc(learningProgress.id))
    .limit(DECOYS)
    .all();
  if (!rows.length) return [];

  const native = await getNativeLanguage(db, userId);
  const meaningRows = await db
    .select({ lemmaId: lemmaMeanings.lemmaId, language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .where(inArray(lemmaMeanings.lemmaId, [...new Set(rows.map((row) => row.lemma.id))]))
    .orderBy(asc(lemmaMeanings.position))
    .all();
  const byLemma = new Map<number, typeof meaningRows>();
  for (const row of meaningRows) byLemma.set(row.lemmaId, [...(byLemma.get(row.lemmaId) ?? []), row]);
  return rows.flatMap(({ lemma, form }) => {
    const all = byLemma.get(lemma.id) ?? [];
    const base = pickMeanings(all, native);
    if (!base.length) return [];
    // Gebeugt wie auf der Karte, sonst fiele die richtige Antwort auf
    const inflected = form && lemma.language === "ja" && isEnglish(all, native);
    const meanings = inflected ? formMeanings({ surface: form.surface, baseForm: lemma.baseForm, pos: lemma.pos, grammar: form.grammar }, base) : base;
    const text = form?.surface ?? lemma.baseForm;
    return [{ text, baseForm: lemma.baseForm, reading: text === lemma.baseForm ? lemma.reading : null, pos: lemma.pos, meanings, allMeanings: [...meanings, ...base] }];
  });
}

/** Falsche Antworten: Wörter ohne gemeinsame Bedeutung, möglichst derselben Wortart */
function pickDecoys(card: ReviewCard, decoys: Decoy[]): Decoy[] {
  const own = new Set([...card.meanings, ...card.baseMeanings, ...card.listNotes.flatMap((entry) => entry.meanings)].map(comparable));
  const suitable = shuffle(decoys.filter((decoy) => decoy.baseForm !== card.baseForm && decoy.text !== card.text && !decoy.allMeanings.some((meaning) => own.has(comparable(meaning)))));
  const picked: Decoy[] = [];
  for (const decoy of [...suitable.filter((entry) => entry.pos === card.pos), ...suitable]) {
    if (picked.length === OPTIONS - 1) break;
    // Auch untereinander verschieden, sonst stünde eine Antwort doppelt da
    if (picked.some((other) => other.text === decoy.text || meaningText(other.meanings) === meaningText(decoy.meanings))) continue;
    picked.push(decoy);
  }
  return picked;
}

export function createTask(kind: ExamKind, card: ReviewCard, decoys: Decoy[]): ExamTask {
  const wrong = kind === "gap" || !card.meanings.length ? [] : pickDecoys(card, decoys);
  if (!wrong.length) return { kind: "gap", card, options: [], answer: -1 };
  const right: ExamOption =
    kind === "meaning" ? { text: meaningText(card.meanings), reading: null } : { text: card.text, reading: card.text === card.baseForm ? card.reading : null };
  const options = shuffle([right, ...wrong.map((decoy) => (kind === "meaning" ? { text: meaningText(decoy.meanings), reading: null } : { text: decoy.text, reading: decoy.reading }))]);
  return { kind, card, options, answer: options.indexOf(right) };
}

/** Stellt eine Prüfung zusammen. Leer, wenn noch zu wenige Wörter fertig geübt sind. */
export async function getExam(db: Db, userId: number, scope: ReviewScope): Promise<ExamTask[]> {
  const now = scope.now ?? new Date();
  const ready = await db
    .select({ id: learningProgress.id })
    .from(learningProgress)
    .where(examFilter(db, userId, scope, now))
    .orderBy(desc(learningProgress.lastSeenAt), asc(learningProgress.id))
    .limit(EXAM_MAX_WORDS)
    .all();
  if (ready.length < EXAM_MIN_WORDS) return [];
  return await createTasks(db, userId, ready.map((row) => row.id), { ...scope, now });
}

/** Aufgaben zu diesen Karten, gemischt und in den Arten, die der Nutzer möchte */
async function createTasks(db: Db, userId: number, ids: number[], scope: ReviewScope): Promise<ExamTask[]> {
  const cards = await describeCards(db, userId, shuffle(ids), scope);
  const decoys = await findDecoys(db, userId, scope.mode);
  const types = await getExamTasks(db, userId);
  const kinds = kindsFor(types);
  const tasks = cards.map((card, index) => createTask(kinds[index % kinds.length], card, decoys));
  // Ohne falsche Antworten zur Auswahl wird aus einer Aufgabe ein Lückentext, auch wenn der nicht gewünscht ist
  const choices = tasks.filter((task) => task.kind !== "gap");
  return types.includes("gap") || !choices.length ? tasks : choices;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Wörter zum Auffrischen, zuerst die, die am ehesten vergessen sind: Je größer der Teil der Wartezeit bis zur nächsten
 * Abfrage, der seit dem letzten Mal vergangen ist, desto unsicherer ist das Wort. Als letztes Mal zählt auch das
 * Auffrischen selbst, so bringt die nächste Runde andere Wörter.
 */
export async function getBrushUp(db: Db, userId: number, scope: ReviewScope): Promise<ExamTask[]> {
  const now = scope.now ?? new Date();
  const rows = await db
    .select({ id: learningProgress.id, card: learningProgress.card, lastSeenAt: learningProgress.lastSeenAt })
    .from(learningProgress)
    .where(brushUpFilter(db, userId, scope, now))
    .orderBy(asc(learningProgress.id))
    .all();
  const waited = ({ card, lastSeenAt }: (typeof rows)[number]) =>
    (now.getTime() - (lastSeenAt?.getTime() ?? 0)) / DAY_MS / Math.max(Number(card?.scheduledDays ?? 0), 1);
  const ids = rows
    .map((row) => ({ id: row.id, waited: waited(row) }))
    .sort((a, b) => b.waited - a.waited)
    .slice(0, EXAM_MAX_WORDS)
    .map(({ id }) => id);
  return ids.length ? await createTasks(db, userId, ids, { ...scope, now }) : [];
}

/** Übernimmt das Ergebnis für ein Wort in der Prüfung. false, wenn es die Karte nicht gibt. */
export const finishExamWord = (db: Db, userId: number, progressId: number, passed: boolean, now = new Date()) =>
  finishWord(db, userId, progressId, passed ? { examPassedAt: now } : null, now);

/** Dasselbe beim Auffrischen. Gewusst wird nur vermerkt, dass das Wort dran war, der Lernplan bleibt. */
export const finishBrushUpWord = (db: Db, userId: number, progressId: number, passed: boolean, now = new Date()) =>
  finishWord(db, userId, progressId, passed ? { lastSeenAt: now } : null, now);

/** passed: was sich bei einem gewussten Wort ändert, null = nicht gewusst */
async function finishWord(db: Db, userId: number, progressId: number, passed: { examPassedAt: Date } | { lastSeenAt: Date } | null, now: Date): Promise<boolean> {
  const own = and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId));
  const progress = await db.select({ id: learningProgress.id }).from(learningProgress).where(own).get();
  if (!progress) return false;
  // Doppelt gesendet oder inzwischen im Trainer bewertet: Dann zählt, was dort steht
  const open = await db
    .select({ id: learningProgress.id })
    .from(learningProgress)
    .where(and(own, eq(learningProgress.status, "learning"), eq(cardStateOf(learningProgress.card), 2)))
    .get();
  if (!open) return true;
  if (passed) await db.update(learningProgress).set(passed).where(own).run();
  else await answerCard(db, userId, progressId, ratings.again, now);
  return true;
}
