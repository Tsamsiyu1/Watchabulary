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
import { pickSentences, type SentencePair, type SentenceSource } from "./sentence-choice.js";
import { answerCard, brushUpFilter, describeCards, EXAM_MIN_WORDS, examFilter, ratings, type ReviewCard, type ReviewExample, type ReviewScope } from "./review.js";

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
/** So viele andere übersetzte Sätze stehen beim Hörverständnis als falsche Antworten zur Auswahl */
const SENTENCE_DECOYS = 300;
/** Mit weniger Sätzen gäbe es oft keine vier verschiedenen Antworten */
const ENOUGH_SENTENCES = 6;

/**
 * gap: das fehlende Wort tippen, meaning: die Bedeutung des Worts wählen, word: das fehlende Wort wählen, listenWord: die
 * Szene hören und das fehlende Wort tippen, listenSentence: den Satz nur hören und seine Bedeutung wählen, watchWord und watchSentence: dasselbe
 * mit Bild
 */
export type ExamKind = "gap" | "meaning" | "word" | "listenWord" | "listenSentence" | "watchWord" | "watchSentence";

/** Szene hören oder sehen und das fehlende Wort tippen */
const isSceneWord = (kind: ExamKind | ExamTaskType) => kind === "listenWord" || kind === "watchWord";
/** Szene hören oder sehen und die Bedeutung des Satzes wählen */
export const isSceneSentence = (kind: ExamKind | ExamTaskType) => kind === "listenSentence" || kind === "watchSentence";
const isTyped = (kind: ExamKind | ExamTaskType) => kind === "gap" || isSceneWord(kind);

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
/** Aufgabe ohne die Karte, um die es geht */
export type TaskBody = Omit<ExamTask, "card">;

/** Was es für das Hörverständnis braucht. Ohne kommen nur die anderen Aufgaben. */
export interface ListeningOptions {
  /** Das Gerät kann Szenen abspielen */
  audio?: boolean;
  /** Übersetzte Sätze */
  sentences?: SentenceSource;
}

/** Aufgaben zum Tippen, je nachdem, was der Nutzer möchte */
export const typedKinds = (types: ExamTaskType[]): ExamKind[] => types.filter((type) => type !== "choice" && isTyped(type)) as ExamKind[];
/** Aufgaben, bei denen die Bedeutung eines Satzes zu wählen ist */
export const sentenceKinds = (types: ExamTaskType[]): ExamKind[] => types.filter((type) => type !== "choice" && isSceneSentence(type)) as ExamKind[];

/** Aufgaben zum Auswählen */
function choiceKinds(types: ExamTaskType[]): ExamKind[] {
  const sentences = sentenceKinds(types);
  return types.includes("choice") ? ["meaning", ...sentences, "word", ...sentences] : sentences;
}

/** Folge der Aufgaben. Ist beides gewünscht, wird die Hälfte getippt. */
function kindsFor(types: ExamTaskType[]): ExamKind[] {
  const typed = typedKinds(types);
  const choices = choiceKinds(types);
  if (!typed.length || !choices.length) return [...typed, ...choices];
  // Beide Reihen gehen am Ende auf, sonst käme etwas öfter dran
  let length = choices.length;
  while (length % typed.length) length += choices.length;
  return Array.from({ length }, (_, i) => [typed[i % typed.length], choices[i % choices.length]]).flat();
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

/** Zum Wort passt eine Szene mit Ton, die auf der Karte vorne steht */
const isAudible = (card: ReviewCard, { audio }: ListeningOptions) => Boolean(audio && card.examples[0]?.jellyfinItemId);

export interface TaskPlan {
  card: ReviewCard;
  /** Gewünschte Aufgabe, dahinter womit es sonst weitergeht */
  kinds: ExamKind[];
}

/**
 * Erstellt zu jedem Plan die erste Aufgabe, die geht. null, wenn es keine davon ist: Die Auswahl braucht falsche
 * Antworten, das Hörverständnis eine Szene mit Ton und das für ganze Sätze dazu eine Übersetzung.
 */
export async function createBodies(plans: TaskPlan[], decoys: Decoy[], listening: ListeningOptions): Promise<(TaskBody | null)[]> {
  const { sentences } = listening;
  const heard = [...new Map(plans.filter(({ card, kinds }) => isSceneSentence(kinds[0]) && isAudible(card, listening)).map(({ card }) => [card.examples[0].subtitleId, card.examples[0]])).values()];
  const translated = new Map<number, SentencePair>();
  let pool: SentencePair[] = [];
  if (sentences && heard.length) {
    const saved = await sentences.saved(heard.map((example) => example.subtitleId));
    const translateAll = async (examples: ReviewExample[]) =>
      (
        await Promise.all(
          examples.map(async (example) => {
            const sentence = saved.get(example.subtitleId) ?? (await sentences.translate(example));
            if (sentence) translated.set(example.subtitleId, { text: example.text, sentence });
            return sentence ? [{ text: example.text, sentence }] : [];
          }),
        )
      ).flat();
    const right = await translateAll(heard);
    // Danach, denn auch die eben übersetzten Sätze taugen als falsche Antworten
    if (right.length) {
      // Darunter sind auch die eben gespeicherten, jeder Satz zählt nur einmal
      pool = [...new Map([...right, ...(await sentences.others(SENTENCE_DECOYS))].map((entry) => [entry.sentence, entry])).values()];
    }
    if (right.length && pool.length < ENOUGH_SENTENCES) {
      // Am Anfang ist kaum etwas übersetzt: Dann helfen die Sätze der übrigen Wörter, die ihre Karten später auch brauchen
      const others = plans.map(({ card }) => card.examples[0]).filter((example) => example && !heard.some(({ subtitleId }) => subtitleId === example.subtitleId));
      pool.push(...(await translateAll(others.slice(0, ENOUGH_SENTENCES - pool.length))));
    }
  }

  const choice = (kind: ExamKind, right: ExamOption, wrong: ExamOption[]): TaskBody | null => {
    if (!wrong.length) return null;
    const options = shuffle([right, ...wrong]);
    return { kind, options, answer: options.indexOf(right) };
  };
  const create = (kind: ExamKind, card: ReviewCard): TaskBody | null => {
    if (kind === "gap") return { kind, options: [], answer: -1 };
    if (isSceneWord(kind)) return isAudible(card, listening) ? { kind, options: [], answer: -1 } : null;
    if (isSceneSentence(kind)) {
      const right = isAudible(card, listening) ? translated.get(card.examples[0].subtitleId) : undefined;
      if (!right) return null;
      const wrong = pickSentences(right, shuffle(pool), OPTIONS - 1);
      return choice(kind, { text: right.sentence, reading: null }, wrong.map((text) => ({ text, reading: null })));
    }
    const wrong = card.meanings.length ? pickDecoys(card, decoys) : [];
    return kind === "meaning"
      ? choice(kind, { text: meaningText(card.meanings), reading: null }, wrong.map((decoy) => ({ text: meaningText(decoy.meanings), reading: null })))
      : choice(kind, { text: card.text, reading: card.text === card.baseForm ? card.reading : null }, wrong.map(({ text, reading }) => ({ text, reading })));
  };
  return plans.map(({ card, kinds }) => {
    for (const kind of kinds) {
      const body = create(kind, card);
      if (body) return body;
    }
    return null;
  });
}

/** Stellt für das Hörverständnis einen Satz mit Ton nach vorne, möglichst einen, dessen Übersetzung schon gespeichert ist */
async function audibleFirst(cards: ReviewCard[], types: ExamTaskType[], { audio, sentences }: ListeningOptions): Promise<ReviewCard[]> {
  if (!audio || !types.some((type) => isSceneWord(type) || isSceneSentence(type))) return cards;
  const saved = types.some(isSceneSentence) && sentences ? await sentences.saved(cards.flatMap((card) => card.examples.map((example) => example.subtitleId))) : new Map<number, string>();
  const rank = ({ jellyfinItemId, subtitleId }: ReviewCard["examples"][number]) => (jellyfinItemId === null ? 2 : saved.has(subtitleId) ? 0 : 1);
  return cards.map((card) => ({ ...card, examples: [...card.examples].sort((a, b) => rank(a) - rank(b)) }));
}

/** Stellt eine Prüfung zusammen. Leer, wenn noch zu wenige Wörter fertig geübt sind. */
export async function getExam(db: Db, userId: number, scope: ReviewScope, listening: ListeningOptions = {}): Promise<ExamTask[]> {
  const now = scope.now ?? new Date();
  const ready = await db
    .select({ id: learningProgress.id })
    .from(learningProgress)
    .where(examFilter(db, userId, scope, now))
    .orderBy(desc(learningProgress.lastSeenAt), asc(learningProgress.id))
    .limit(EXAM_MAX_WORDS)
    .all();
  if (ready.length < EXAM_MIN_WORDS) return [];
  return await createTasks(db, userId, ready.map((row) => row.id), { ...scope, now }, listening);
}

/** Aufgaben zu diesen Karten, gemischt und in den Arten, die der Nutzer möchte */
async function createTasks(db: Db, userId: number, ids: number[], scope: ReviewScope, listening: ListeningOptions): Promise<ExamTask[]> {
  const types = await getExamTasks(db, userId);
  const cards = await audibleFirst(await describeCards(db, userId, shuffle(ids), scope), types, listening);
  const decoys = await findDecoys(db, userId, scope.mode);
  const silent = types.filter((type) => type === "gap" || type === "choice");
  const plans = cards.map((card, index): TaskPlan => {
    const order = kindsFor(silent.length && !isAudible(card, listening) ? silent : types);
    const rotated = order.map((_, offset) => order[(index + offset) % order.length]);
    // Geht die erste nicht, möglichst wieder eine zum Tippen oder wieder eine zum Auswählen
    const wanted = [true, false].flatMap((same) => rotated.filter((kind) => (isTyped(kind) === isTyped(rotated[0])) === same));
    // Geht keine der gewünschten Aufgaben, dann die ähnlichste und zuletzt ein Lückentext, der geht immer
    return { card, kinds: [...new Set<ExamKind>([...wanted, ...(isTyped(rotated[0]) ? [] : (["meaning"] as const)), "gap"])] };
  });
  const tasks = (await createBodies(plans, decoys, listening)).map((body, index): ExamTask => ({ ...body!, card: cards[index] }));
  // Wer nichts tippen möchte, bekommt einen Lückentext nur, wenn sonst gar nichts übrig bleibt
  const choices = tasks.filter((task) => task.kind !== "gap");
  return typedKinds(types).length || !choices.length ? tasks : choices;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * Wörter zum Auffrischen, zuerst die, die am ehesten vergessen sind: Je größer der Teil der Wartezeit bis zur nächsten
 * Abfrage, der seit dem letzten Mal vergangen ist, desto unsicherer ist das Wort. Als letztes Mal zählt auch das
 * Auffrischen selbst, so bringt die nächste Runde andere Wörter.
 */
export async function getBrushUp(db: Db, userId: number, scope: ReviewScope, listening: ListeningOptions = {}): Promise<ExamTask[]> {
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
  return ids.length ? await createTasks(db, userId, ids, { ...scope, now }, listening) : [];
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
