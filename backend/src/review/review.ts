import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { DefaultScheduler, Rating, type Grade } from "ts-fsrs";

import type { Db } from "../db/index.js";
import {
  learningProgress,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  occurrences,
  reviewLogs,
  subtitles,
  users,
  wordForms,
  type LearningMode,
} from "../db/schema.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { jlptLevelsFor } from "../vocabulary/jlpt.js";

/**
 * Vokabeltrainer im Stil von Anki mit FSRS (ts-fsrs, Modell FSRS-7).
 *
 * Eine Karte ist ein Eintrag in learning_progress mit Status "learning".
 * Solange `card` leer ist, gilt sie als neu. Neue Karten werden pro Tag
 * begrenzt (users.new_cards_per_day), fällige Karten kommen immer.
 */

export const DESIRED_RETENTION = 0.9;
/** Lernkarten, die in so vielen Minuten fällig werden, dürfen vorgezogen werden (wie in Anki). */
export const LEARN_AHEAD_MS = 20 * 60 * 1000;

const scheduler = await DefaultScheduler({
  desiredRetention: DESIRED_RETENTION,
  learningSteps: ["1m", "10m"],
  relearningSteps: ["10m"],
  enableFuzz: true,
  maximumInterval: 36_500,
});

export const ratings = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy } as const;

type StoredCard = Record<string, unknown>;
type FsrsCard = ReturnType<typeof scheduler.newCard>;

/** JSON aus der Datenbank wieder in eine ts-fsrs-Karte (mit Date-Feldern) umwandeln. */
function reviveCard(stored: StoredCard): FsrsCard {
  const card = { ...stored } as Record<string, unknown>;
  for (const key of ["dueAt", "lastReviewAt"]) {
    const value = card[key];
    card[key] = value == null ? null : new Date(value as string);
  }
  return card as unknown as FsrsCard;
}

const cardState = (card: StoredCard | null): number => (card ? Number(card.state ?? 0) : 0);

export interface ReviewScope {
  mode: LearningMode;
  /** Nur Wörter, die in dieser Episode vorkommen */
  mediaUnitId?: number | null;
  /** Beginn des heutigen Tages beim Nutzer (für das Tageslimit neuer Karten) */
  dayStart: Date;
  now?: Date;
}

export interface ReviewCounts {
  /** Neue Karten, die heute noch drankommen */
  new: number;
  /** Fällige Karten in den Lernschritten (1 Min, 10 Min) */
  learning: number;
  /** Fällige Wiederholungen */
  review: number;
  /** Wann die nächste Karte fällig wird, wenn gerade nichts ansteht */
  nextDueAt: string | null;
}

/** Bedingung: Karte gehört zum Modus und (optional) zur Episode. */
function scopeFilter(db: Db, userId: number, scope: ReviewScope) {
  const target = scope.mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const conditions = [
    eq(learningProgress.userId, userId),
    eq(learningProgress.status, "learning"),
    isNotNull(target),
  ];
  if (scope.mediaUnitId) {
    const column = scope.mode === "form" ? wordForms.id : wordForms.lemmaId;
    const inEpisode = db
      .selectDistinct({ id: column })
      .from(occurrences)
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .where(eq(subtitles.mediaUnitId, scope.mediaUnitId));
    conditions.push(inArray(target, inEpisode));
  }
  return and(...conditions);
}

/** Wie viele neue Karten heute schon zum ersten Mal gelernt wurden. */
function newCardsStartedToday(db: Db, userId: number, dayStart: Date): number {
  const row = db
    .select({ count: sql<number>`count(distinct ${reviewLogs.progressId})` })
    .from(reviewLogs)
    .where(and(eq(reviewLogs.userId, userId), eq(reviewLogs.state, 0), gte(reviewLogs.reviewedAt, dayStart)))
    .get();
  return row?.count ?? 0;
}

function newCardsLeftToday(db: Db, userId: number, dayStart: Date): number {
  const user = db.select({ limit: users.newCardsPerDay }).from(users).where(eq(users.id, userId)).get();
  return Math.max(0, (user?.limit ?? 20) - newCardsStartedToday(db, userId, dayStart));
}

export function getReviewCounts(db: Db, userId: number, scope: ReviewScope): ReviewCounts {
  const now = scope.now ?? new Date();
  const filter = scopeFilter(db, userId, scope);

  const newAvailable =
    db
      .select({ count: sql<number>`count(*)` })
      .from(learningProgress)
      .where(and(filter, isNull(learningProgress.card)))
      .get()?.count ?? 0;

  const due = db
    .select({ card: learningProgress.card })
    .from(learningProgress)
    .where(and(filter, isNotNull(learningProgress.card), lte(learningProgress.nextReviewAt, now)))
    .all();

  const next = db
    .select({ at: learningProgress.nextReviewAt })
    .from(learningProgress)
    .where(and(filter, isNotNull(learningProgress.card)))
    .orderBy(asc(learningProgress.nextReviewAt))
    .limit(1)
    .get();

  return {
    new: Math.min(newAvailable, newCardsLeftToday(db, userId, scope.dayStart)),
    learning: due.filter((d) => [1, 3].includes(cardState(d.card))).length,
    review: due.filter((d) => cardState(d.card) === 2).length,
    nextDueAt: next?.at ? next.at.toISOString() : null,
  };
}

export interface ReviewExample {
  mediaUnitId: number;
  /** z. B. "Detektiv Conan · S1E3" */
  source: string;
  subtitleId: number;
  startTime: number;
  text: string;
  positionStart: number;
  positionEnd: number;
  endTime: number;
  /** Verknüpftes Jellyfin-Video, falls vorhanden (für die Szene) */
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
}

export interface ReviewCard {
  progressId: number;
  kind: LearningMode;
  /** "new" | "learning" | "review" | "relearning" */
  state: "new" | "learning" | "review" | "relearning";
  /** Vorderseite: die Form (食べました) oder die Grundform (食べる) */
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  grammar: string | null;
  meanings: string[];
  /** JLPT-Stufe (5 = N5 … 1 = N1), sonst null */
  jlpt: number | null;
  /** Beispielsätze aus den Untertiteln */
  examples: ReviewExample[];
  /** Nächste Fälligkeit je Bewertung (ISO-Zeit), für die Beschriftung der Knöpfe */
  intervals: Record<keyof typeof ratings, string>;
}

const STATE_NAMES = ["new", "learning", "review", "relearning"] as const;

/** Nächste Karte: zuerst fällige, dann neue (im Tageslimit), zuletzt bald fällige Lernkarten. */
export function getNextCard(
  db: Db,
  userId: number,
  scope: ReviewScope & { language?: string },
): ReviewCard | null {
  const now = scope.now ?? new Date();
  const filter = scopeFilter(db, userId, scope);
  const columns = { id: learningProgress.id, card: learningProgress.card };

  const pick =
    db
      .select(columns)
      .from(learningProgress)
      .where(and(filter, isNotNull(learningProgress.card), lte(learningProgress.nextReviewAt, now)))
      .orderBy(asc(learningProgress.nextReviewAt))
      .limit(1)
      .get() ??
    (newCardsLeftToday(db, userId, scope.dayStart) > 0
      ? db
          .select(columns)
          .from(learningProgress)
          .where(and(filter, isNull(learningProgress.card)))
          .orderBy(asc(learningProgress.addedAt), asc(learningProgress.id))
          .limit(1)
          .get()
      : undefined) ??
    db
      .select(columns)
      .from(learningProgress)
      .where(
        and(
          filter,
          isNotNull(learningProgress.card),
          lte(learningProgress.nextReviewAt, new Date(now.getTime() + LEARN_AHEAD_MS)),
          or(sql`json_extract(${learningProgress.card}, '$.state') = 1`, sql`json_extract(${learningProgress.card}, '$.state') = 3`),
        ),
      )
      .orderBy(asc(learningProgress.nextReviewAt))
      .limit(1)
      .get();

  if (!pick) return null;
  return describeCard(db, pick.id, pick.card, { now, mediaUnitId: scope.mediaUnitId, language: scope.language });
}

function describeCard(
  db: Db,
  progressId: number,
  stored: StoredCard | null,
  options: { now: Date; mediaUnitId?: number | null; language?: string },
): ReviewCard | null {
  const progress = db.select().from(learningProgress).where(eq(learningProgress.id, progressId)).get();
  if (!progress) return null;

  const kind: LearningMode = progress.formId != null ? "form" : "lemma";
  const lemmaId =
    progress.lemmaId ??
    db.select({ lemmaId: wordForms.lemmaId }).from(wordForms).where(eq(wordForms.id, progress.formId!)).get()?.lemmaId;
  const lemma = lemmaId != null ? db.select().from(lemmas).where(eq(lemmas.id, lemmaId)).get() : undefined;
  if (!lemma) return null;
  const form = progress.formId != null ? db.select().from(wordForms).where(eq(wordForms.id, progress.formId)).get() : undefined;

  const language = options.language ?? "ger";
  const allMeanings = db
    .select({ language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .where(eq(lemmaMeanings.lemmaId, lemma.id))
    .orderBy(asc(lemmaMeanings.position))
    .all();
  const preferred = allMeanings.filter((m) => m.language === language);
  const meanings = (preferred.length ? preferred : allMeanings.filter((m) => m.language === "eng")).map((m) => m.meaning);

  const card = stored ? reviveCard(stored) : scheduler.newCard({ now: options.now });
  const intervals = {} as Record<keyof typeof ratings, string>;
  for (const { grade, card: next } of scheduler.preview({ card, now: options.now })) {
    const name = (Object.keys(ratings) as (keyof typeof ratings)[]).find((key) => ratings[key] === grade);
    if (name) intervals[name] = new Date(next.dueAt as unknown as Date).toISOString();
  }

  return {
    progressId,
    kind,
    state: STATE_NAMES[cardState(stored)] ?? "new",
    text: form?.surface ?? lemma.baseForm,
    baseForm: lemma.baseForm,
    reading: lemma.reading,
    pos: lemma.pos,
    grammar: form && form.grammar.length ? formatGrammar(form.grammar) : null,
    meanings,
    jlpt: jlptLevelsFor(db, [lemma.id]).get(lemma.id) ?? null,
    examples: findExamples(db, kind, form?.id ?? lemma.id, options.mediaUnitId),
    intervals,
  };
}

/** Bis zu drei Beispielsätze, bevorzugt aus der gewählten Episode, kurze Sätze zuerst. */
function findExamples(db: Db, kind: LearningMode, id: number, mediaUnitId?: number | null): ReviewExample[] {
  const rows = db
    .select({
      mediaUnitId: subtitles.mediaUnitId,
      subtitleId: subtitles.id,
      startTime: subtitles.startTime,
      endTime: subtitles.endTime,
      text: subtitles.text,
      jellyfinItemId: mediaUnits.jellyfinItemId,
      jellyfinMediaSourceId: mediaUnits.jellyfinMediaSourceId,
      positionStart: occurrences.positionStart,
      positionEnd: occurrences.positionEnd,
      title: media.title,
      season: mediaUnits.season,
      number: mediaUnits.number,
    })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(kind === "form" ? eq(wordForms.id, id) : eq(wordForms.lemmaId, id))
    .orderBy(
      ...(mediaUnitId ? [sql`${subtitles.mediaUnitId} = ${mediaUnitId} DESC`] : []),
      sql`length(${subtitles.text})`,
      asc(subtitles.startTime),
    )
    .limit(3)
    .all();

  return rows.map(({ title, season, number, ...row }) => ({
    ...row,
    source: [title, number != null ? (season != null ? `S${season}E${number}` : `Folge ${number}`) : null]
      .filter(Boolean)
      .join(" · "),
  }));
}

export class ReviewError extends Error {}

/** Bewertet eine Karte und plant sie neu. */
export function answerCard(db: Db, userId: number, progressId: number, rating: Grade, now = new Date()) {
  const progress = db
    .select()
    .from(learningProgress)
    .where(and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId)))
    .get();
  if (!progress) throw new ReviewError("Karte nicht gefunden");
  if (progress.status !== "learning") throw new ReviewError("Wort ist nicht im Trainer");

  const before = progress.card ? reviveCard(progress.card) : scheduler.newCard({ now });
  const { card, revlog } = scheduler.review({ card: before, grade: rating, now });
  const stored = JSON.parse(JSON.stringify(card)) as StoredCard;

  db.transaction((tx) => {
    tx.update(learningProgress)
      .set({
        card: stored,
        nextReviewAt: new Date(card.dueAt as unknown as Date),
        lastSeenAt: now,
        correctCount: sql`${learningProgress.correctCount} + ${rating === Rating.Again ? 0 : 1}`,
        wrongCount: sql`${learningProgress.wrongCount} + ${rating === Rating.Again ? 1 : 0}`,
      })
      .where(eq(learningProgress.id, progressId))
      .run();
    tx.insert(reviewLogs)
      .values({
        userId,
        progressId,
        rating,
        state: cardState(progress.card),
        reviewedAt: now,
        log: JSON.parse(JSON.stringify(revlog)) as Record<string, unknown>,
      })
      .run();
  });

  return { progressId, dueAt: stored.dueAt as string, state: STATE_NAMES[cardState(stored)] };
}

/**
 * Nimmt alle noch nicht bewerteten Vokabeln einer Episode in den Trainer auf
 * (ohne Funktionswörter; "gekannt" und "ignoriert" bleiben draußen).
 */
export function addEpisodeToDeck(db: Db, userId: number, mediaUnitId: number, mode: LearningMode): number {
  const column = mode === "form" ? wordForms.id : wordForms.lemmaId;
  const ids = db
    .selectDistinct({ id: column })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .where(and(eq(subtitles.mediaUnitId, mediaUnitId), notInArray(lemmas.pos, FUNCTION_WORD_POS)))
    .orderBy(sql`min(${subtitles.startTime})`)
    .groupBy(column)
    .all()
    .map((row) => row.id);
  if (ids.length === 0) return 0;

  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const existing = new Map(
    db
      .select({ id: learningProgress.id, targetId: target, status: learningProgress.status })
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), inArray(target, ids)))
      .all()
      .map((row) => [row.targetId, row]),
  );

  const now = Date.now();
  let added = 0;
  db.transaction((tx) => {
    ids.forEach((id, index) => {
      // Reihenfolge wie in der Episode: addedAt steigt mit dem ersten Auftreten
      const addedAt = new Date(now + index);
      const row = existing.get(id);
      if (row && row.status !== "new") return;
      if (row) {
        tx.update(learningProgress).set({ status: "learning", addedAt }).where(eq(learningProgress.id, row.id)).run();
      } else {
        tx.insert(learningProgress)
          .values({
            userId,
            formId: mode === "form" ? id : null,
            lemmaId: mode === "lemma" ? id : null,
            status: "learning",
            addedAt,
          })
          .run();
      }
      added++;
    });
  });
  return added;
}
