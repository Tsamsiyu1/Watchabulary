import { createHash } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { DefaultScheduler, Rating, type Grade } from "ts-fsrs";

import type { Db } from "../db/index.js";
import {
  BOOK_UNIT,
  learningProgress,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  occurrences,
  reviewLogs,
  subtitles,
  users,
  vocabularyLists,
  vocabularyListWords,
  wordForms,
  type LearningMode,
} from "../db/schema.js";
import { pickMeanings } from "../languages.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { isStudied } from "../study/studied.js";
import { inLearningLanguage, inOwnList, isVisible, occursVisibly } from "../users/access.js";
import { getNativeLanguage, getNewCardOrder } from "../users/settings.js";
import { FUNCTION_WORD_POS, isEnglish } from "../vocabulary/episode-vocabulary.js";
import { formMeanings } from "../vocabulary/form-meaning.js";
import { jlptLevelsFor } from "../vocabulary/jlpt.js";
import { cardStateOf, lemmaIsLearnable, lemmaOf, targetIsLearnable } from "../vocabulary/learnable.js";
import { easiestSentences } from "./new-words.js";

/**
 * Vokabeltrainer im Stil von Anki mit FSRS (ts-fsrs, Modell FSRS-7).
 *
 * Eine Karte ist ein Eintrag in learning_progress mit Status "learning".
 * Solange `card` leer ist, gilt sie als neu. Neue Karten werden pro Tag
 * begrenzt (users.new_cards_per_day), fällige Karten kommen immer.
 */

export const DESIRED_RETENTION = 0.9;
/** Lernkarten, die in so vielen Minuten fällig werden, lassen sich auf Wunsch vorziehen. */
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

/** Ab so vielen fertig geübten Wörtern bietet die App eine Prüfung an (exam.ts) */
export const EXAM_MIN_WORDS = 5;

/** Welche Folgen gemeint sind. Ohne Angabe alles, was importiert ist. */
export interface EpisodeScope {
  /** Nur diese Episode */
  mediaUnitId?: number | null;
  /** Nur diese Serie (bzw. dieser Film) */
  mediaId?: number | null;
  /** Mit mediaId: nur diese Staffel, null = Folgen ohne Staffel, undefined = alle */
  season?: number | null;
}

/** Platz der Folge in der Serie: Staffel, dann Nummer. Specials (Staffel 0) und Folgen ohne Staffel zuletzt. */
const episodeRank = sql`(coalesce(nullif(${mediaUnits.season}, 0), 9000) * 1000000000000000 + coalesce(${mediaUnits.number}, 0) * 100000000000)`;
/** Wie episodeRank, dazu Zeit und Stelle im Satz, als eine Zahl */
const occurrenceRank = sql`(${episodeRank} + ${subtitles.startTime} * 1000 + ${occurrences.positionStart})`;

/** Bedingung auf media_units, undefined ohne Einschränkung. */
export function episodeFilter({ mediaUnitId, mediaId, season }: EpisodeScope): SQL | undefined {
  if (mediaUnitId) return eq(mediaUnits.id, mediaUnitId);
  if (!mediaId) return undefined;
  return and(
    eq(mediaUnits.mediaId, mediaId),
    season === undefined ? undefined : season === null ? isNull(mediaUnits.season) : eq(mediaUnits.season, season),
  );
}

export interface ReviewScope extends EpisodeScope {
  mode: LearningMode;
  /** Beginn des heutigen Tages beim Nutzer (für das Tageslimit neuer Karten) */
  dayStart: Date;
  now?: Date;
  /**
   * Bald fällige Lernkarten vorziehen, die zuletzt bis zu diesem Zeitpunkt dran waren. So kommt jede dabei nur
   * einmal, und eine mit „Again“ bewertete nicht endlos wieder.
   */
  ahead?: Date | null;
  /** Nur diese Karten (IDs), auch solche, die noch nicht im Trainer sind: der JLPT-Modus, siehe study/jlpt-cards.ts */
  cards?: number[];
  /** Mit cards: Sie stammen aus dieser Vokabelliste, neue Wörter kommen in deren Reihenfolge */
  listId?: number | null;
  /**
   * Videos auch aus Titeln, die der Nutzer sehen darf, aber nicht lernt: der JLPT-Modus, denn er fragt Wörter aus
   * allem ab. Sonst kommen sie nur aus dem, was er lernt.
   */
  allVideos?: boolean;
  /** Neue Karten in der Reihenfolge von `cards` statt in der eingestellten: Vorbereitung auf eine Folge */
  cardsInOrder?: boolean;
}

export interface ReviewCounts {
  /** Neue Karten, die heute noch drankommen */
  new: number;
  /** Weitere neue Karten, die erst an den nächsten Tagen drankommen */
  newLater: number;
  /** Fällige Karten in den Lernschritten (1 Min, 10 Min) */
  learning: number;
  /** Lernkarten, die in den nächsten 20 Minuten fällig werden und sich vorziehen lassen */
  learningSoon: number;
  /** Fällige Wiederholungen */
  review: number;
  /** Fertig geübte Wörter, die noch in keiner Prüfung gewusst wurden. 0, solange es für eine Prüfung zu wenige sind. */
  exam: number;
  /** Fertig geübte Wörter, die nicht fällig sind und sich trotzdem auffrischen lassen (exam.ts) */
  brushUp: number;
  /** Wann die nächste Karte fällig wird, wenn gerade nichts ansteht */
  nextDueAt: string | null;
  /** Uhrzeit des Servers, für `ahead` */
  now: string;
}

/** Bedingung: Karte gehört zum Modus und (optional) zu Episode, Staffel oder Serie. */
function scopeFilter(db: Db, userId: number, scope: ReviewScope) {
  const target = scope.mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const conditions = [
    eq(learningProgress.userId, userId),
    scope.cards
      ? and(inArray(learningProgress.status, ["learning", "new"]), inArray(learningProgress.id, scope.cards))
      : eq(learningProgress.status, "learning"),
    isNotNull(target),
    targetIsLearnable(scope.mode, target, userId),
    // Was in einer anderen Sprache begonnen ist, wartet, bis man wieder zu ihr wechselt
    inLearningLanguage(userId, lemmaOf(scope.mode, target)),
    // Begonnene Karten bleiben, auch wenn man den Titel nicht mehr sehen darf. Neue daraus kommen nicht dran.
    or(
      isNotNull(learningProgress.card),
      occursVisibly(userId, scope.mode, target),
      inOwnList(userId, lemmaOf(scope.mode, target)),
    ),
  ];
  const episodes = episodeFilter(scope);
  if (episodes) {
    const column = scope.mode === "form" ? wordForms.id : wordForms.lemmaId;
    const inEpisode = db
      .selectDistinct({ id: column })
      .from(occurrences)
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .where(episodes);
    conditions.push(inArray(target, inEpisode));
  }
  return and(...conditions);
}

/** Wie viele neue Karten heute schon zum ersten Mal gelernt wurden. */
async function newCardsStartedToday(db: Db, userId: number, dayStart: Date): Promise<number> {
  const row = await db
    .select({ count: sql<number>`count(distinct ${reviewLogs.progressId})` })
    .from(reviewLogs)
    .where(and(eq(reviewLogs.userId, userId), eq(reviewLogs.state, 0), gte(reviewLogs.reviewedAt, dayStart)))
    .get();
  return row?.count ?? 0;
}

async function newCardsLeftToday(db: Db, userId: number, dayStart: Date): Promise<number> {
  const user = await db
    .select({ limit: users.newCardsPerDay, extra: users.extraNewCards, extraAt: users.extraNewCardsAt })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  const extra = user?.extraAt && user.extraAt >= dayStart ? user.extra : 0;
  return Math.max(0, (user?.limit ?? 20) + extra - (await newCardsStartedToday(db, userId, dayStart)));
}

/** So viele Karten lassen sich auf einmal vorlernen */
export const MAX_EXTRA_NEW_CARDS = 100;

/** Vorlernen: heute noch `count` neue Karten mehr. Das Tageslimit bleibt, wie es ist. */
export async function addExtraNewCards(db: Db, userId: number, count: number, scope: { dayStart: Date; now?: Date }) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_EXTRA_NEW_CARDS) {
    throw new ReviewError(`Extra cards: 1 to ${MAX_EXTRA_NEW_CARDS}`);
  }
  const { limit } = (await db.select({ limit: users.newCardsPerDay }).from(users).where(eq(users.id, userId)).get())!;
  // Vom Stand jetzt aus gerechnet, falls das Limit heute schon überschritten ist (z. B. weil es verkleinert wurde)
  const wanted = (await newCardsStartedToday(db, userId, scope.dayStart)) + (await newCardsLeftToday(db, userId, scope.dayStart)) + count;
  await db
    .update(users)
    .set({ extraNewCards: Math.max(0, wanted - limit), extraNewCardsAt: scope.now ?? new Date() })
    .where(eq(users.id, userId))
    .run();
}

/** Karte steckt in den Lernschritten und ist in den nächsten 20 Minuten fällig. */
const dueSoon = (now: Date) =>
  and(
    isNotNull(learningProgress.card),
    lte(learningProgress.nextReviewAt, new Date(now.getTime() + LEARN_AHEAD_MS)),
    or(eq(cardStateOf(learningProgress.card), 1), eq(cardStateOf(learningProgress.card), 3)),
  );

/** Karten zum Auffrischen: Die Lernschritte sind geschafft, und gerade ist keine Wiederholung fällig. */
export function brushUpFilter(db: Db, userId: number, scope: ReviewScope, now: Date): SQL | undefined {
  // Bei der Vorbereitung auf eine Folge fallen gelernte Wörter aus `cards` heraus, dann zählen alle aus der Folge
  const cards = scope.cardsInOrder ? undefined : scope.cards;
  return and(
    scopeFilter(db, userId, { ...scope, cards }),
    eq(learningProgress.status, "learning"),
    eq(cardStateOf(learningProgress.card), 2),
    gt(learningProgress.nextReviewAt, now),
  );
}

/** Karten für die Prüfung: wie zum Auffrischen, aber nur Wörter, die seit dem letzten „Again“ in keiner Prüfung gewusst wurden */
export const examFilter = (db: Db, userId: number, scope: ReviewScope, now: Date): SQL | undefined =>
  and(brushUpFilter(db, userId, scope, now), isNull(learningProgress.examPassedAt));

export async function getReviewCounts(db: Db, userId: number, scope: ReviewScope): Promise<ReviewCounts> {
  const now = scope.now ?? new Date();
  const filter = scopeFilter(db, userId, scope);

  const newAvailable =
    (await db
      .select({ count: sql<number>`count(*)` })
      .from(learningProgress)
      .where(and(filter, isNull(learningProgress.card)))
      .get())?.count ?? 0;

  const due = await db
    .select({ card: learningProgress.card })
    .from(learningProgress)
    .where(and(filter, isNotNull(learningProgress.card), lte(learningProgress.nextReviewAt, now)))
    .all();

  const next = await db
    .select({ at: learningProgress.nextReviewAt })
    .from(learningProgress)
    .where(and(filter, isNotNull(learningProgress.card)))
    .orderBy(asc(learningProgress.nextReviewAt))
    .limit(1)
    .get();

  const soon = await db
    .select({ count: sql<number>`count(*)` })
    .from(learningProgress)
    .where(and(filter, dueSoon(now), gt(learningProgress.nextReviewAt, now)))
    .get();

  const countCards = async (where: SQL | undefined) =>
    (await db.select({ count: sql<number>`count(*)` }).from(learningProgress).where(where).get())?.count ?? 0;
  const exam = await countCards(examFilter(db, userId, scope, now));

  const newToday = Math.min(newAvailable, await newCardsLeftToday(db, userId, scope.dayStart));
  return {
    new: newToday,
    newLater: newAvailable - newToday,
    learning: due.filter((d) => [1, 3].includes(cardState(d.card))).length,
    learningSoon: soon?.count ?? 0,
    review: due.filter((d) => cardState(d.card) === 2).length,
    exam: exam >= EXAM_MIN_WORDS ? exam : 0,
    brushUp: await countCards(brushUpFilter(db, userId, scope, now)),
    nextDueAt: next?.at ? next.at.toISOString() : null,
    now: now.toISOString(),
  };
}

/** Die am längsten fällige Wiederholung und ein Titel, in dem das Wort vorkommt, null = es steht keine an */
export async function getLongestDueWord(db: Db, userId: number, scope: ReviewScope): Promise<{ word: string; source: string | null } | null> {
  const target = scope.mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const row = await db
    .select({ formId: learningProgress.formId, lemmaId: learningProgress.lemmaId })
    .from(learningProgress)
    .where(and(scopeFilter(db, userId, scope), eq(cardStateOf(learningProgress.card), 2), lte(learningProgress.nextReviewAt, scope.now ?? new Date())))
    .orderBy(asc(learningProgress.nextReviewAt), asc(target))
    .limit(1)
    .get();
  if (!row) return null;
  const word =
    scope.mode === "form"
      ? await db.select({ text: wordForms.surface }).from(wordForms).where(eq(wordForms.id, row.formId!)).get()
      : await db.select({ text: lemmas.baseForm }).from(lemmas).where(eq(lemmas.id, row.lemmaId!)).get();
  const place = await db
    .select({ title: media.title })
    .from(occurrences)
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(and(scope.mode === "form" ? eq(wordForms.id, row.formId!) : eq(wordForms.lemmaId, row.lemmaId!), isStudied(userId), isVisible(userId)))
    .orderBy(asc(occurrences.id))
    .limit(1)
    .get();
  return { word: word!.text, source: place?.title ?? null };
}

export interface ReviewExample {
  mediaUnitId: number;
  /** "episode", "movie" oder "chapter" */
  unitType: string;
  /** z. B. "Detektiv Conan · S1E3" */
  source: string;
  subtitleId: number;
  /** Millisekunden, bei Büchern die Nummer des Satzes */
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
  /** Bedeutungen der Vorderseite, bei Formen passend gebeugt (won't do statt to do) */
  meanings: string[];
  /** Nur bei gebeugten Formen: Bedeutungen der Grundform */
  baseMeanings: string[];
  /** JLPT- bzw. CEFR-Stufe (5 = N5 … 1 = N1, 6 = A1 … 1 = C2), sonst null */
  jlpt: number | null;
  /** Was die Vokabellisten des Nutzers zu diesem Wort sagen: eigene Bedeutungen und Notizen */
  listNotes: { list: string; meanings: string[]; note: string }[];
  /** Beispielsätze aus den Untertiteln */
  examples: ReviewExample[];
  /** Stellen mit Video, zwischen denen man auf der Karte wechseln kann */
  sceneCount: number;
  /** Nächste Fälligkeit je Bewertung (ISO-Zeit), für die Beschriftung der Knöpfe */
  intervals: Record<keyof typeof ratings, string>;
}

const STATE_NAMES = ["new", "learning", "review", "relearning"] as const;

/**
 * Platz der Serien untereinander: Die zuerst aufgenommene kommt zuerst. Gezählt werden nur Wörter, die in
 * genau einer Serie vorkommen, denn die übrigen sagen nicht, welche gemeint war. Serien ohne solche Wörter zuletzt.
 */
async function seriesRank(db: Db, userId: number, mode: LearningMode): Promise<SQL> {
  if ((await db.select({ id: media.id }).from(media).limit(2).all()).length < 2) return sql`${mediaUnits.mediaId}`;
  const target = mode === "form" ? sql`lp.form_id` : sql`lp.lemma_id`;
  // Meist entscheidet schon die zweite Stelle eines Wortes, alle zu zählen dauert Sekunden. LIMIT 1 statt NOT EXISTS, weil
  // Postgres sonst doch alle Fundstellen liest.
  const seriesOf = (word: SQL) => sql`FROM word_forms wf
    JOIN occurrences o ON o.form_id = wf.id
    JOIN subtitles s ON s.id = o.subtitle_id
    JOIN media_units mu ON mu.id = s.media_unit_id
    WHERE ${mode === "form" ? sql`wf.id` : sql`wf.lemma_id`} = ${word}`;
  const order = await db.rows<{ mediaId: number }>(sql`
    WITH word AS MATERIALIZED (
      SELECT ${target} AS target, lp.added_at, (SELECT mu.media_id ${seriesOf(target)} LIMIT 1) AS media_id
      FROM learning_progress lp
      WHERE lp.user_id = ${userId} AND lp.status = 'learning' AND ${target} IS NOT NULL
    )
    SELECT word.media_id AS "mediaId" FROM word
    WHERE word.media_id IS NOT NULL AND (SELECT mu.media_id ${seriesOf(sql`word.target`)} AND mu.media_id <> word.media_id LIMIT 1) IS NULL
    GROUP BY word.media_id
    ORDER BY min(word.added_at), word.media_id
  `);
  if (order.length === 0) return sql`${mediaUnits.mediaId}`;
  const cases = order.map(({ mediaId }, index) => sql`when ${mediaId} then ${index}`);
  return sql`case ${mediaUnits.mediaId} ${sql.join(cases, sql` `)} else ${order.length} + ${mediaUnits.mediaId} end`;
}

/** seriesRank für eine Anfrage: erst berechnet, wenn es gebraucht wird, und dann nur einmal */
type SeriesRank = () => Promise<SQL>;
function seriesRankOnce(db: Db, userId: number, mode: LearningMode): SeriesRank {
  let rank: Promise<SQL> | undefined;
  return () => (rank ??= seriesRank(db, userId, mode));
}

/**
 * Nächste neue Karte in der eingestellten Reihenfolge (users.new_card_order):
 * - appearance: wie die Wörter in der Serie vorkommen, bei mehreren Serien eine nach der anderen
 * - easy: je Serie zuerst nach JLPT- bzw. CEFR-Stufe (N5 bis N1, A1 bis C2, dann Wörter ohne Stufe)
 *   (im JLPT-Modus geht die Stufe immer vor)
 * - common: was in den gewählten Folgen (sonst in allen) am häufigsten vorkommt, über alle Serien hinweg
 * Beim Lernen einer Vokabelliste zählt statt des Vorkommens der Platz in der Liste. Wörter aus Listen, die in keiner
 * Folge vorkommen, sind sonst zuletzt dran.
 */
async function firstNewCard(db: Db, userId: number, scope: ReviewScope, filter: SQL | undefined, series: SeriesRank): Promise<PickedCard | undefined> {
  const target = scope.mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  let open: NewCard[] = (
    await db
      .select({ id: learningProgress.id, target })
      .from(learningProgress)
      .where(and(filter, isNull(learningProgress.card)))
      .orderBy(asc(learningProgress.id))
      .all()
  ).map((row) => ({ id: row.id, target: row.target!, level: 0 }));
  const pick = (card: NewCard | undefined): PickedCard | undefined => card && { id: card.id, card: null };
  if (open.length < 2 && !episodeFilter(scope)) return pick(open[0]);
  if (scope.cards && scope.cardsInOrder) {
    const rank = new Map(scope.cards.map((id, index) => [id, index]));
    return pick(bestOf(open, (card) => rank.get(card.id)!)[0]);
  }

  // Zuerst alles, was am Wort selbst hängt. Danach sind meist nur noch wenige Karten übrig.
  const order = await getNewCardOrder(db, userId);
  if (order === "easy" || (scope.cards && !scope.listId)) {
    const levels = await levelsOf(db, scope.mode, open.map((card) => card.target));
    open = open.map((card) => ({ ...card, level: levels.get(card.target) ?? 0 }));
  }
  if (scope.listId ? order === "easy" : scope.cards) open = bestOf(open, (card) => -card.level);
  if (order === "common") open = await mostCommon(db, userId, scope, open);
  if (scope.listId) {
    const places = await listPositions(db, scope.mode, scope.listId);
    open = bestOf(open, (card) => places.get(card.target) ?? Infinity);
  }
  const first = await firstToAppear(db, userId, scope, open, { series, byLevel: order === "easy" });
  // Wörter aus Listen, die in keiner Folge vorkommen, zuletzt
  return pick(first ?? (episodeFilter(scope) ? undefined : bestOf(open, (card) => -card.level)[0]));
}

interface PickedCard {
  id: number;
  card: StoredCard | null;
}

interface NewCard {
  id: number;
  /** ID der Form oder Grundform, je nach Lernmodus */
  target: number;
  /** JLPT- bzw. CEFR-Stufe, 0 = keine oder für die Reihenfolge egal */
  level: number;
}

/** Alle mit dem kleinsten Wert, in unveränderter Reihenfolge */
function bestOf<T>(list: T[], value: (item: T) => number): T[] {
  const values = list.map(value);
  const best = values.reduce((a, b) => Math.min(a, b), Infinity);
  return list.filter((_, index) => values[index] === best);
}

/** So viele IDs gehen in eine Abfrage */
const IDS_PER_QUERY = 5000;
const inChunks = (ids: number[]) =>
  Array.from({ length: Math.ceil(ids.length / IDS_PER_QUERY) }, (_, i) => ids.slice(i * IDS_PER_QUERY, (i + 1) * IDS_PER_QUERY));

/** Stufe dieser Formen oder Grundformen, nur Wörter mit Stufe */
async function levelsOf(db: Db, mode: LearningMode, targets: number[]): Promise<Map<number, number>> {
  const levels = new Map<number, number>();
  for (const ids of inChunks(targets)) {
    const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
    const rows = await db.rows<{ target: number; level: number | null }>(
      mode === "form"
        ? sql`SELECT wf.id AS target, (SELECT level FROM lemma_jlpt WHERE lemma_id = wf.lemma_id) AS level FROM word_forms wf WHERE wf.id IN (${list})`
        : sql`SELECT lemma_id AS target, level FROM lemma_jlpt WHERE lemma_id IN (${list})`,
    );
    for (const { target, level } of rows) if (level !== null) levels.set(target, level);
  }
  return levels;
}

/** Platz in der Vokabelliste je Form oder Grundform */
async function listPositions(db: Db, mode: LearningMode, listId: number): Promise<Map<number, number>> {
  const rows = await db.rows<{ target: number; position: number }>(
    mode === "form"
      ? sql`SELECT wf.id AS target, lw.position FROM vocabulary_list_words lw JOIN word_forms wf ON wf.lemma_id = lw.lemma_id WHERE lw.list_id = ${listId}`
      : sql`SELECT lemma_id AS target, position FROM vocabulary_list_words WHERE list_id = ${listId}`,
  );
  return new Map(rows.map((row) => [row.target, row.position]));
}

/** Die Karten, deren Wort in den gewählten Folgen (sonst in allen, die der Nutzer sehen darf) am häufigsten vorkommt */
async function mostCommon(db: Db, userId: number, scope: ReviewScope, open: NewCard[]): Promise<NewCard[]> {
  const column = scope.mode === "form" ? wordForms.id : wordForms.lemmaId;
  const episodes = episodeFilter(scope);
  const countVisible = async (where: SQL) =>
    await db
      .select({ target: column, times: sql<number>`count(*)` })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .where(and(where, isVisible(userId)))
      .groupBy(column)
      .all();
  if (episodes) {
    const times = new Map((await countVisible(episodes)).map((row) => [row.target, row.times]));
    return bestOf(open, (card) => -(times.get(card.target) ?? 0));
  }

  // Wie oft ein Wort überhaupt vorkommt, steht im Index. Öfter kann es auch in dem nicht vorkommen, was der Nutzer sehen
  // darf. Genau gezählt wird deshalb nur, bis kein weiteres mehr vorne liegen kann.
  const rows = await db.rows<{ target: number; times: number }>(sql`
    SELECT ${scope.mode === "form" ? sql`o.form_id` : sql`wf.lemma_id`} AS target, sum(o.times) AS times
    FROM (SELECT form_id, count(*) AS times FROM occurrences GROUP BY form_id) o
    ${scope.mode === "form" ? sql`` : sql`JOIN word_forms wf ON wf.id = o.form_id`}
    GROUP BY 1
  `);
  const atMost = new Map(rows.map((row) => [row.target, row.times]));
  const sorted = open.map((card) => ({ card, limit: atMost.get(card.target) ?? 0 })).sort((a, b) => b.limit - a.limit);
  let best = 0;
  let result = open;
  for (const { card, limit } of sorted) {
    if (limit < best || limit === 0) break;
    const times = (await countVisible(eq(column, card.target)))[0]?.times ?? 0;
    if (times > best) [best, result] = [times, []];
    if (times === best && best > 0) result.push(card);
  }
  return result.sort((a, b) => a.id - b.id);
}

/** So viele Folgen werden der Reihe nach durchsucht, bevor sich der Weg über die Wörter lohnen kann */
const UNITS_TO_WALK = 20;
/** Bis zu so vielen Fundstellen geht es über die Wörter schneller */
const FEW_OCCURRENCES = 50_000;

/**
 * Die Karte, deren Wort in der Reihenfolge der Serien und Folgen zuerst vorkommt, mit `byLevel` innerhalb der Serie die
 * mit der leichtesten Stufe. undefined, wenn keines in den gewählten Folgen vorkommt, die der Nutzer sehen darf.
 *
 * Häufige Wörter haben zusammen Millionen Fundstellen. Deshalb geht die Suche Folge für Folge vor und hört beim ersten
 * Treffer auf. Sind nur noch seltene Wörter übrig, schaut sie stattdessen nach, wo diese vorkommen.
 */
async function firstToAppear(db: Db, userId: number, scope: ReviewScope, open: NewCard[], { series, byLevel }: { series: SeriesRank; byLevel: boolean }): Promise<NewCard | undefined> {
  const episodes = episodeFilter(scope);
  const units = await db
    .select({ id: mediaUnits.id, mediaId: mediaUnits.mediaId })
    .from(mediaUnits)
    .where(and(episodes, isVisible(userId)))
    .orderBy(...(episodes ? [] : [await series()]), episodeRank, asc(mediaUnits.id))
    .all();
  const cards = new Map(open.map((card) => [card.target, card]));
  const easiest = open.reduce((level, card) => Math.max(level, card.level), 0);
  const inForms = scope.mode === "form";

  let best: { card: NewCard; mediaId: number } | undefined;
  const found = () => best?.card;
  /** Nimmt das nächste Wort in der Reihenfolge des Vorkommens. true, sobald kein späteres mehr vorne liegen kann. */
  const take = (target: number, mediaId: number): boolean => {
    if (best && best.mediaId !== mediaId) return true;
    const card = cards.get(target);
    if (card && (!best || (byLevel && card.level > best.card.level))) best = { card, mediaId };
    return best !== undefined && (!byLevel || best.card.level === easiest);
  };

  for (const [index, unit] of units.entries()) {
    if (best && best.mediaId !== unit.mediaId) break;
    if (index === UNITS_TO_WALK && !best) {
      const places = await placesOfFew(db, scope.mode, [...cards.keys()]);
      if (places) {
        const order = new Map(units.map(({ id }, position) => [id, position]));
        const visible = places.flatMap((place) => (order.has(place.unitId) ? [{ ...place, position: order.get(place.unitId)! }] : []));
        visible.sort((a, b) => a.position - b.position || a.place - b.place || cards.get(a.target)!.id - cards.get(b.target)!.id);
        for (const { target, position } of visible) if (take(target, units[position].mediaId)) break;
        return found();
      }
    }
    // CROSS JOIN: SQLite soll mit den Zeilen der Folge anfangen, nicht mit den Karten
    const words = await db.rows<{ target: number }>(sql`
      SELECT ${inForms ? sql`lp.form_id` : sql`lp.lemma_id`} AS target
      FROM subtitles s
      CROSS JOIN occurrences o
      ${inForms ? sql`` : sql`CROSS JOIN word_forms wf`}
      CROSS JOIN learning_progress lp
      WHERE s.media_unit_id = ${unit.id} AND o.subtitle_id = s.id AND lp.user_id = ${userId} AND lp.card IS NULL
        AND ${inForms ? sql`lp.form_id = o.form_id` : sql`wf.id = o.form_id AND lp.lemma_id = wf.lemma_id`}
      ORDER BY s.start_time, o.position_start, lp.id
    `);
    if (words.some(({ target }) => take(target, unit.mediaId))) break;
  }
  return found();
}

/** Wo diese Formen bzw. Grundformen vorkommen, je Folge die erste Stelle. null, wenn es zu viele Stellen sind. */
async function placesOfFew(db: Db, mode: LearningMode, targets: number[]) {
  const column = mode === "form" ? wordForms.id : wordForms.lemmaId;
  const chunks = inChunks(targets);
  let count = 0;
  for (const ids of chunks) {
    const row = await db
      .select({ count: sql<number>`count(*)` })
      .from(wordForms)
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .where(inArray(column, ids))
      .get();
    count += row?.count ?? 0;
    if (count > FEW_OCCURRENCES) return null;
  }
  const places: { target: number; unitId: number; place: number }[] = [];
  for (const ids of chunks) {
    const rows = await db
      .select({ target: column, unitId: subtitles.mediaUnitId, place: sql<number>`min(${subtitles.startTime} * 1000 + ${occurrences.positionStart})` })
      .from(wordForms)
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .where(inArray(column, ids))
      .groupBy(column, subtitles.mediaUnitId)
      .all();
    for (const row of rows) places.push(row);
  }
  return places;
}

/**
 * Zuerst fällige Karten, dann neue (im Tageslimit), zuletzt mit `ahead` bald fällige Lernkarten.
 * Mit `after` die Karte, die voraussichtlich auf diese folgt.
 */
async function pickCard(db: Db, userId: number, scope: ReviewScope, now: Date, series: SeriesRank, after?: { id: number; card: StoredCard | null }) {
  const filter = and(scopeFilter(db, userId, scope), after ? ne(learningProgress.id, after.id) : undefined);
  const columns = { id: learningProgress.id, card: learningProgress.card };
  // Ist die Karte davor selbst neu, zählt sie schon zum Tageslimit
  const reserved = after && !after.card ? 1 : 0;

  return (
    (await db
      .select(columns)
      .from(learningProgress)
      .where(and(filter, isNotNull(learningProgress.card), lte(learningProgress.nextReviewAt, now)))
      .orderBy(asc(learningProgress.nextReviewAt))
      .limit(1)
      .get()) ??
    ((await newCardsLeftToday(db, userId, scope.dayStart)) > reserved
      ? (await firstNewCard(db, userId, scope, filter, series))
      : undefined) ??
    (scope.ahead
      ? await db
          .select(columns)
          .from(learningProgress)
          .where(and(filter, dueSoon(now), lte(learningProgress.lastSeenAt, scope.ahead)))
          .orderBy(asc(learningProgress.nextReviewAt))
          .limit(1)
          .get()
      : undefined)
  );
}

/** Beispielsatz der Karte, die voraussichtlich auf `progressId` folgt, damit der Browser ihre Szene schon laden kann. */
export async function getUpcomingExample(db: Db, userId: number, progressId: number, scope: ReviewScope): Promise<ReviewExample | null> {
  const columns = { id: learningProgress.id, card: learningProgress.card, formId: learningProgress.formId, lemmaId: learningProgress.lemmaId };
  const find = (id: number) =>
    db
      .select(columns)
      .from(learningProgress)
      .where(and(eq(learningProgress.id, id), eq(learningProgress.userId, userId)))
      .get();
  const current = await find(progressId);
  if (!current) return null;
  const series = seriesRankOnce(db, userId, scope.mode);
  const pick = await pickCard(db, userId, scope, scope.now ?? new Date(), series, current);
  const next = pick && (await find(pick.id));
  const target = next?.formId ?? next?.lemmaId;
  if (!next || target == null) return null;
  return (await findExamples(db, userId, next.formId != null ? "form" : "lemma", target, { progressId: next.id, card: next.card, video: Boolean(scope.cards), allVideos: scope.allVideos, series }, episodeFilter(scope))).examples[0] ?? null;
}

/** Die nächste Stelle mit Video nach `previous`, nach der letzten wieder die erste. null, wenn es keine andere gibt. */
export async function getOtherScene(db: Db, userId: number, progressId: number, scope: EpisodeScope & Pick<ReviewScope, "allVideos">, previous?: number): Promise<ReviewExample | null> {
  const progress = await db
    .select({ formId: learningProgress.formId, lemmaId: learningProgress.lemmaId })
    .from(learningProgress)
    .where(and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId)))
    .get();
  const target = progress?.formId ?? progress?.lemmaId;
  if (target == null) return null;
  const kind = progress!.formId != null ? "form" : "lemma";
  const places = (await findCardPlaces(db, userId, kind, target, { episodes: episodeFilter(scope), allVideos: scope.allVideos, series: seriesRankOnce(db, userId, kind) }))
    .map((place) => place.example)
    .filter((example) => example.jellyfinItemId !== null);
  const next = places[(places.findIndex((place) => place.subtitleId === previous) + 1) % places.length];
  return next && next.subtitleId !== previous ? next : null;
}

/** Nächste Karte des Trainers */
export async function getNextCard(
  db: Db,
  userId: number,
  scope: ReviewScope,
): Promise<ReviewCard | null> {
  const now = scope.now ?? new Date();
  const series = seriesRankOnce(db, userId, scope.mode);
  const pick = await pickCard(db, userId, scope, now, series);
  if (!pick) return null;
  return await describeCard(db, pick.id, pick.card, { now, episodes: episodeFilter(scope), video: Boolean(scope.cards), allVideos: scope.allVideos, series });
}

/** So viele weitere neue Karten nennt getNewCards */
const WAITING_CARDS = 50;

/**
 * Die nächsten `count` neuen Karten in der eingestellten Reihenfolge, höchstens so viele, wie das Tageslimit noch
 * zulässt. waiting: IDs einiger weiterer, die danach kommen.
 */
export async function getNewCards(db: Db, userId: number, scope: ReviewScope, count: number): Promise<{ cards: ReviewCard[]; waiting: number[] }> {
  const now = scope.now ?? new Date();
  const series = seriesRankOnce(db, userId, scope.mode);
  const wanted = Math.min(count, await newCardsLeftToday(db, userId, scope.dayStart));
  const ids: number[] = [];
  const others = () => and(scopeFilter(db, userId, scope), notInArray(learningProgress.id, ids));
  const cards: ReviewCard[] = [];
  while (ids.length < wanted) {
    const pick = await firstNewCard(db, userId, scope, others(), series);
    if (!pick) break;
    ids.push(pick.id);
    const card = await describeCard(db, pick.id, null, { now, episodes: episodeFilter(scope), video: Boolean(scope.cards), allVideos: scope.allVideos, series });
    if (card) cards.push(card);
  }
  if (!cards.length) return { cards, waiting: [] };
  const waiting = await db
    .select({ id: learningProgress.id })
    .from(learningProgress)
    .where(and(others(), isNull(learningProgress.card)))
    .orderBy(asc(learningProgress.id))
    .limit(WAITING_CARDS)
    .all();
  return { cards, waiting: waiting.map((row) => row.id) };
}

/** Mehrere begonnene Karten auf einmal, in der Reihenfolge von `ids` */
export async function describeCards(db: Db, userId: number, ids: number[], scope: ReviewScope): Promise<ReviewCard[]> {
  if (!ids.length) return [];
  const series = seriesRankOnce(db, userId, scope.mode);
  const rows = await db
    .select({ id: learningProgress.id, card: learningProgress.card })
    .from(learningProgress)
    .where(and(eq(learningProgress.userId, userId), inArray(learningProgress.id, ids)))
    .all();
  const stored = new Map(rows.map((row) => [row.id, row.card]));
  const cards: ReviewCard[] = [];
  for (const id of ids) {
    if (!stored.has(id)) continue;
    const card = await describeCard(db, id, stored.get(id)!, { now: scope.now ?? new Date(), episodes: episodeFilter(scope), allVideos: scope.allVideos, series });
    if (card) cards.push(card);
  }
  return cards;
}

async function describeCard(
  db: Db,
  progressId: number,
  stored: StoredCard | null,
  options: { now: Date; episodes?: SQL; video?: boolean; allVideos?: boolean; series: SeriesRank },
): Promise<ReviewCard | null> {
  const progress = await db.select().from(learningProgress).where(eq(learningProgress.id, progressId)).get();
  if (!progress) return null;

  const kind: LearningMode = progress.formId != null ? "form" : "lemma";
  const lemmaId =
    progress.lemmaId ??
    (await db.select({ lemmaId: wordForms.lemmaId }).from(wordForms).where(eq(wordForms.id, progress.formId!)).get())?.lemmaId;
  const lemma = lemmaId != null ? (await db.select().from(lemmas).where(eq(lemmas.id, lemmaId)).get()) : undefined;
  if (!lemma) return null;
  const form = progress.formId != null ? (await db.select().from(wordForms).where(eq(wordForms.id, progress.formId)).get()) : undefined;

  const native = await getNativeLanguage(db, progress.userId);
  const allMeanings = await db
    .select({ language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .where(eq(lemmaMeanings.lemmaId, lemma.id))
    .orderBy(asc(lemmaMeanings.position))
    .all();
  const inLists = await db
    .select({ list: vocabularyLists.name, reading: vocabularyListWords.reading, meanings: vocabularyListWords.meanings, note: vocabularyListWords.note })
    .from(vocabularyListWords)
    .innerJoin(vocabularyLists, eq(vocabularyListWords.listId, vocabularyLists.id))
    .where(and(eq(vocabularyListWords.lemmaId, lemma.id), eq(vocabularyLists.userId, progress.userId)))
    .orderBy(asc(vocabularyLists.id))
    .all();
  const base = pickMeanings(allMeanings, native);
  // Ohne Eintrag im Wörterbuch gilt die Bedeutung aus der Liste
  const onlyInList = base.length ? undefined : inLists.find((entry) => entry.meanings);
  const inflected = form && lemma.language === "ja" && isEnglish(allMeanings, native);
  const meanings =
    onlyInList?.meanings ??
    (inflected ? formMeanings({ surface: form.surface, baseForm: lemma.baseForm, pos: lemma.pos, grammar: form.grammar }, base) : base);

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
    reading: inLists.find((entry) => entry.reading)?.reading ?? lemma.reading,
    pos: lemma.pos,
    grammar: form && form.grammar.length ? formatGrammar(form.grammar) : null,
    meanings,
    baseMeanings: meanings.join() === base.join() ? [] : base,
    listNotes: inLists
      // Was schon als Bedeutung auf der Karte steht, nicht wiederholen
      .map((entry) => ({ list: entry.list, note: entry.note, meanings: entry === onlyInList ? [] : (entry.meanings ?? []) }))
      .filter((entry) => entry.note || entry.meanings.length > 0),
    jlpt: (await jlptLevelsFor(db, [lemma.id])).get(lemma.id) ?? null,
    ...await findExamples(db, progress.userId, kind, form?.id ?? lemma.id, { progressId, card: stored, video: options.video, allVideos: options.allVideos, series: options.series }, options.episodes),
    intervals,
  };
}

/** Folge oder Kapitel, wie es in einer Fundstelle steht */
export interface SourceUnit {
  unitType: string;
  season: number | null;
  number: number | null;
  /** Überschrift eines Kapitels, bei Folgen nicht gezeigt */
  unitTitle: string | null;
}

/** Fundstelle, z. B. "Detektiv Conan · S1E3" oder "Kokoro · 先生と私" */
export const sourceLabel = (title: string, { unitType, season, number, unitTitle }: SourceUnit) =>
  unitType === BOOK_UNIT ? `${title} · ${unitTitle ?? `Chapter ${number}`}` : [title, number != null ? (season != null ? `S${season}E${number}` : `Episode ${number}`) : null].filter(Boolean).join(" · ");

/**
 * Alle Stellen in den Untertiteln, auf die `where` zutrifft, jeder Satz einmal. Mit `userId` nur solche, die er sehen darf, und es haben nur Stellen aus
 * Folgen ein Video, die der Nutzer lernt, mit `allVideos` aus allen. Ohne gilt das nicht (Wörterverwaltung für Admins).
 */
export async function findPlaces(db: Db, where: SQL, options: { orderBy?: SQL[]; preferred?: SQL; userId?: number; allVideos?: boolean } = {}) {
  const { userId, allVideos = false } = options;
  const studied = userId === undefined ? sql`1 = 1` : isStudied(userId);
  const rows = await db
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
      unitType: mediaUnits.type,
      unitTitle: mediaUnits.title,
      season: mediaUnits.season,
      number: mediaUnits.number,
      studied: sql<number>`CASE WHEN ${studied} THEN 1 ELSE 0 END`,
      preferred: options.preferred ? sql<number>`CASE WHEN ${options.preferred} THEN 1 ELSE 0 END` : sql<number>`1`,
    })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(and(where, userId === undefined ? undefined : isVisible(userId)))
    .orderBy(...(options.orderBy ?? []), asc(subtitles.startTime), asc(occurrences.positionStart))
    .all();

  const seen = new Set<number>();
  return rows
    .filter((row) => !seen.has(row.subtitleId) && seen.add(row.subtitleId))
    .map(({ title, unitTitle, season, number, preferred, studied, ...row }) => ({
      preferred: Number(preferred) === 1,
      studied: Number(studied) === 1,
      example: {
        ...row,
        ...(allVideos || Number(studied) === 1 ? {} : { jellyfinItemId: null, jellyfinMediaSourceId: null }),
        source: sourceLabel(title, { unitType: row.unitType, unitTitle, season, number }),
      } satisfies ReviewExample,
    }));
}

/** So viele Sätze stehen höchstens auf der Karte */
const EXAMPLES_SHOWN = 3;

/** Zufallszahl, die für denselben Schlüssel gleich bleibt */
const randomFrom = (key: string) => createHash("sha256").update(key).digest().readUInt32BE();

/**
 * Welche von `count` Stellen bei der wievielten Wiederholung dran ist: eine zufällige, nie zweimal hintereinander
 * dieselbe. Passen alle auf die Karte, ist es beim ersten Mal die erste. Aus Karte und Wiederholung berechnet, damit beim Neuladen und
 * beim Vorausladen der Szene dieselbe herauskommt.
 */
export function placeIndex(progressId: number, reps: number, count: number): number {
  if (count < 2) return 0;
  let index = count > EXAMPLES_SHOWN ? randomFrom(`${progressId}:0`) % count : 0;
  for (let round = 1; round <= reps; round++) {
    const other = randomFrom(`${progressId}:${round}`) % (count - 1);
    index = other < index ? other : other + 1;
  }
  return index;
}

/**
 * Alle Stellen zum Wort einer Karte: die gewählten Folgen zuerst, dann die, die der Nutzer lernt, dann frühe Folgen und
 * darin kurze Sätze.
 */
async function findCardPlaces(db: Db, userId: number, kind: LearningMode, id: number, { episodes, allVideos, series }: { episodes?: SQL; allVideos?: boolean; series: SeriesRank }) {
  return await findPlaces(db, kind === "form" ? eq(wordForms.id, id) : eq(wordForms.lemmaId, id), {
    preferred: episodes,
    userId,
    allVideos,
    orderBy: [
      ...(episodes ? [sql`CASE WHEN ${episodes} THEN 0 ELSE 1 END`] : []),
      sql`CASE WHEN ${isStudied(userId)} THEN 0 ELSE 1 END`,
      // Der Satz soll aus der Folge kommen, wegen der das Wort dran ist
      await series(),
      episodeRank,
      sql`length(${subtitles.text})`,
    ],
  });
}

/**
 * Bis zu drei Beispielsätze. Gibt es mehr Stellen, sind es zufällige, bei jeder Wiederholung andere. Bevorzugt werden die
 * gewählten Folgen, dann die, die der Nutzer lernt, und Stellen mit Video. Sätze aus Büchern haben nie eins und zählen
 * dabei so viel wie die mit Video. Darunter gehen Sätze vor, in denen der Nutzer alle anderen Wörter schon versteht,
 * sonst die mit den wenigsten neuen Wörtern. Bei bis zu drei Stellen stehen alle da, frühe Folgen und kurze Sätze
 * zuerst, und nur der erste Satz wechselt.
 */
async function findExamples(
  db: Db,
  userId: number,
  kind: LearningMode,
  id: number,
  /** video: schon beim ersten Mal eine Stelle mit Video nehmen, auch wenn sie nicht die früheste ist */
  turn: { progressId: number; card: StoredCard | null; video?: boolean; allVideos?: boolean; series: SeriesRank },
  episodes?: SQL,
): Promise<Pick<ReviewCard, "examples" | "sceneCount">> {
  const places = await findCardPlaces(db, userId, kind, id, { episodes, allVideos: turn.allVideos, series: turn.series });
  const reps = Number(turn.card?.reps ?? 0);
  const narrow = (list: typeof places, test: (place: (typeof places)[number]) => boolean) =>
    list.some(test) ? list.filter(test) : list;
  const studied = (list: typeof places) => narrow(list, (p) => p.studied);
  const playable = (list: typeof places) => narrow(list, (p) => p.example.jellyfinItemId !== null || (!turn.video && p.example.unitType === BOOK_UNIT));
  const preferred = narrow(places, (p) => p.preferred);
  // Mit allen Videos geht ein fremder Titel mit Video vor einem gelernten ohne
  const allowed = turn.allVideos ? studied(playable(preferred)) : playable(studied(preferred));
  const { understood, easiest } = await easiestSentences(db, userId, { mode: kind, target: id, atLeast: EXAMPLES_SHOWN }, allowed);

  let shown = understood.length ? [...new Set([understood[0], ...places])] : places;
  if (reps > 0 || turn.video || places.length > EXAMPLES_SHOWN) {
    const choices = understood.length ? understood : easiest;
    const chosen = choices[placeIndex(turn.progressId, reps, choices.length)];
    // Die übrigen aus derselben Auswahl, erst wenn sie nicht reicht, aus allen
    const picked = new Set([chosen]);
    for (const list of [choices, easiest, places]) {
      const rest = list.filter((place) => !picked.has(place));
      for (let n = 0; rest.length && picked.size < EXAMPLES_SHOWN; n++) {
        const index = places.length > EXAMPLES_SHOWN ? randomFrom(`${turn.progressId}:${reps}:${n}`) % rest.length : 0;
        picked.add(rest.splice(index, 1)[0]);
      }
    }
    shown = places.length ? [...picked] : [];
  }
  return {
    examples: shown.slice(0, EXAMPLES_SHOWN).map((place) => place.example),
    sceneCount: places.filter((place) => place.example.jellyfinItemId !== null).length,
  };
}

export class ReviewError extends Error {}

/** Bewertet eine Karte und plant sie neu. */
export async function answerCard(db: Db, userId: number, progressId: number, rating: Grade, now = new Date()) {
  return db.transaction(async (tx) => {
    const progress = await tx
      .select()
      .from(learningProgress)
      .where(and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId)))
      .get();
    if (!progress) throw new ReviewError("Card not found");
    // "new": aus dem JLPT-Modus oder der Vorbereitung auf eine Folge, kommt mit der ersten Antwort in den Trainer
    if (progress.status !== "learning" && progress.status !== "new") throw new ReviewError("Word is not in the trainer");

    const before = progress.card ? reviveCard(progress.card) : scheduler.newCard({ now });
    const { card, revlog } = scheduler.review({ card: before, grade: rating, now });
    const stored = JSON.parse(JSON.stringify(card)) as StoredCard;

    await tx.update(learningProgress)
      .set({
        status: "learning",
        ...(progress.status === "new" ? { addedAt: now } : {}),
        card: stored,
        nextReviewAt: new Date(card.dueAt as unknown as Date),
        lastSeenAt: now,
        ...(rating === Rating.Again ? { examPassedAt: null } : {}),
        correctCount: sql`${learningProgress.correctCount} + ${rating === Rating.Again ? 0 : 1}`,
        wrongCount: sql`${learningProgress.wrongCount} + ${rating === Rating.Again ? 1 : 0}`,
      })
      .where(eq(learningProgress.id, progressId))
      .run();
    await tx.insert(reviewLogs)
      .values({
        userId,
        progressId,
        rating,
        state: cardState(progress.card),
        reviewedAt: now,
        log: JSON.parse(JSON.stringify(revlog)) as Record<string, unknown>,
      })
      .run();

    return { progressId, dueAt: stored.dueAt as string, state: STATE_NAMES[cardState(stored)] };
  });
}

/**
 * Nimmt alle noch nicht bewerteten Vokabeln einer Episode, Staffel oder Serie in den Trainer auf
 * (ohne Funktionswörter und Wörter ohne Bedeutung; "gekannt" und "ignoriert" bleiben draußen).
 */
export async function addToDeck(db: Db, userId: number, scope: EpisodeScope & { lemmaIds?: number[] }, mode: LearningMode): Promise<number> {
  const column = mode === "form" ? wordForms.id : wordForms.lemmaId;
  return db.transaction(async (tx) => {
    const ids = (await tx
      .select({ id: column })
      .from(occurrences)
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
      .where(and(episodeFilter(scope), isVisible(userId), scope.lemmaIds && inArray(lemmas.id, scope.lemmaIds), notInArray(lemmas.pos, FUNCTION_WORD_POS), lemmaIsLearnable(lemmas.id)))
      .orderBy(sql`min(${occurrenceRank})`)
      .groupBy(column)
      .all())
      .map((row) => row.id);
    if (ids.length === 0) return 0;

    const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
    const existing = new Map(
      (await tx
        .select({ id: learningProgress.id, targetId: target, status: learningProgress.status })
        .from(learningProgress)
        // Ohne die IDs in der Abfrage: bei einer ganzen Serie wären es zu viele für SQLite
        .where(and(eq(learningProgress.userId, userId), isNotNull(target)))
        .all())
        .map((row) => [row.targetId, row]),
    );

    const now = Date.now();
    let added = 0;
    for (const [index, id] of ids.entries()) {
      const addedAt = new Date(now + index);
      const row = existing.get(id);
      if (row && row.status !== "new") continue;
      if (row) {
        await tx.update(learningProgress).set({ status: "learning", addedAt, lastSeenAt: null }).where(eq(learningProgress.id, row.id)).run();
      } else {
        await tx.insert(learningProgress)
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
    }
    return added;
  });
}
