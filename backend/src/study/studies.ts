import { and, eq, inArray, isNotNull, isNull, notInArray, or } from "drizzle-orm";

import type { Db } from "../db/index.js";
import {
  learningModes,
  learningProgress,
  mediaUnits,
  occurrences,
  studies,
  subtitles,
  wordForms,
  type LearningMode,
  type StudyKind,
} from "../db/schema.js";
import { addToDeck, episodeFilter, type EpisodeScope } from "../review/review.js";
import { getLearningMode } from "../users/settings.js";

type Study = typeof studies.$inferSelect;
interface Unit {
  id: number;
  mediaId: number;
  season: number | null;
}

/** Was gelernt werden soll: eine Folge, eine Staffel (season) oder die ganze Serie bzw. der Film */
export type StudyTarget = { mediaId: number; season?: number | null; mediaUnitId?: undefined } | { mediaUnitId: number };

const covers = (study: Study, unit: Unit) =>
  study.mediaId === unit.mediaId &&
  (study.kind === "series" || (study.kind === "season" ? study.season === unit.season : study.mediaUnitId === unit.id));

const scopeOf = (study: Study): EpisodeScope =>
  study.kind === "episode"
    ? { mediaUnitId: study.mediaUnitId }
    : { mediaId: study.mediaId, season: study.kind === "season" ? study.season : undefined };

export async function listStudies(db: Db, userId: number): Promise<Study[]> {
  return await db.select().from(studies).where(eq(studies.userId, userId)).all();
}

/** Wodurch eine Folge gelernt wird, null = gar nicht */
export function studyingUnit(list: Study[], unit: Unit): StudyKind | null {
  const kinds = list.filter((study) => covers(study, unit)).map((study) => study.kind);
  return (["series", "season", "episode"] as const).find((kind) => kinds.includes(kind)) ?? null;
}

/** Ob eine Serie ganz ("all") oder zum Teil ("some") gelernt wird */
export function studyingMedia(list: Study[], mediaId: number): "all" | "some" | null {
  const own = list.filter((study) => study.mediaId === mediaId);
  return own.some((study) => study.kind === "series") ? "all" : own.length > 0 ? "some" : null;
}

export function studyingSeason(list: Study[], mediaId: number, season: number | null): "series" | "season" | null {
  const own = list.filter((study) => study.mediaId === mediaId);
  if (own.some((study) => study.kind === "series")) return "series";
  return own.some((study) => study.kind === "season" && study.season === season) ? "season" : null;
}

async function resolve(db: Db, target: StudyTarget) {
  if (target.mediaUnitId === undefined) {
    const { mediaId, season } = target;
    return { kind: season === undefined ? ("series" as const) : ("season" as const), mediaId, season: season ?? null, mediaUnitId: null };
  }
  const unit = await db
    .select({ id: mediaUnits.id, mediaId: mediaUnits.mediaId, season: mediaUnits.season })
    .from(mediaUnits)
    .where(eq(mediaUnits.id, target.mediaUnitId))
    .get();
  return unit ? { kind: "episode" as const, mediaId: unit.mediaId, season: unit.season, mediaUnitId: unit.id } : null;
}

/** Ab jetzt lernen. Gibt zurück, wie viele Wörter in den Trainer kamen. */
export async function startStudy(db: Db, userId: number, target: StudyTarget): Promise<number> {
  const wanted = await resolve(db, target);
  if (!wanted) return 0;
  const { kind, mediaId, season, mediaUnitId } = wanted;
  await db.transaction(async (tx) => {
    const own = (await listStudies(tx, userId)).filter((study) => study.mediaId === mediaId);
    // Schon über die Serie, die Staffel oder genau so dabei
    if (own.some((s) => s.kind === "series" || (s.kind === "season" && kind !== "series" && s.season === season))) return;
    if (own.some((s) => s.kind === "episode" && s.mediaUnitId === mediaUnitId && kind === "episode")) return;

    // Engeres geht im Neuen auf
    const inSeason = tx
      .select({ id: mediaUnits.id })
      .from(mediaUnits)
      .where(and(eq(mediaUnits.mediaId, mediaId), season === null ? isNull(mediaUnits.season) : eq(mediaUnits.season, season)));
    if (kind !== "episode") {
      await tx
        .delete(studies)
        .where(and(eq(studies.userId, userId), eq(studies.mediaId, mediaId), kind === "season" ? inArray(studies.mediaUnitId, inSeason) : undefined))
        .run();
    }
    await tx
      .insert(studies)
      .values({ userId, kind, mediaId, season: kind === "season" ? season : null, mediaUnitId, createdAt: new Date() })
      .run();
  });
  return await addToDeck(
    db,
    userId,
    kind === "episode" ? { mediaUnitId } : { mediaId, season: kind === "season" ? season : undefined },
    await getLearningMode(db, userId),
  );
}

/** Formen oder Grundformen, die in den Folgen vorkommen */
const wordsIn = (db: Db, mode: LearningMode, scopes: EpisodeScope[]) =>
  db
    .select({ id: mode === "form" ? wordForms.id : wordForms.lemmaId })
    .from(occurrences)
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .where(or(...scopes.map(episodeFilter)));

/**
 * Nicht mehr lernen. Wörter, die nur deshalb im Trainer waren und noch nie dran waren, kommen wieder heraus.
 * Angefangene und von Hand aufgenommene bleiben.
 */
export async function stopStudy(db: Db, userId: number, target: StudyTarget): Promise<void> {
  const wanted = await resolve(db, target);
  if (!wanted) return;
  await db.transaction(async (tx) => {
    const all = await listStudies(tx, userId);
    const isWanted = (s: Study) =>
      s.kind === wanted.kind &&
      s.mediaId === wanted.mediaId &&
      (s.kind === "series" || (s.kind === "season" ? s.season === wanted.season : s.mediaUnitId === wanted.mediaUnitId));
    const ended = all.filter(isWanted);
    const rest = all.filter((s) => !isWanted(s));
    if (ended.length === 0) return;
    await tx.delete(studies).where(inArray(studies.id, ended.map((s) => s.id))).run();

    for (const mode of learningModes) {
      const word = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
      await tx
        .delete(learningProgress)
        .where(
          and(
            eq(learningProgress.userId, userId),
            eq(learningProgress.status, "learning"),
            isNull(learningProgress.card),
            isNull(learningProgress.lastSeenAt),
            isNotNull(word),
            inArray(word, wordsIn(tx, mode, ended.map(scopeOf))),
            rest.length > 0 ? notInArray(word, wordsIn(tx, mode, rest.map(scopeOf))) : undefined,
          ),
        )
        .run();
    }
  });
}

/** Neue Wörter aus allem aufnehmen, was gelernt wird. Ohne `userId` für alle Nutzer. */
export async function syncStudies(db: Db, filter: { userId?: number; lemmaIds?: number[] } = {}): Promise<void> {
  const list = await db.select().from(studies).where(filter.userId ? eq(studies.userId, filter.userId) : undefined).orderBy(studies.id).all();
  for (const study of list) {
    await addToDeck(db, study.userId, { ...scopeOf(study), lemmaIds: filter.lemmaIds }, await getLearningMode(db, study.userId));
  }
}

/** Eine Folge ist neu oder hat neue Untertitel: für alle aufnehmen, die sie lernen wollen. */
export async function syncUnit(db: Db, mediaUnitId: number): Promise<void> {
  const unit = await db
    .select({ id: mediaUnits.id, mediaId: mediaUnits.mediaId, season: mediaUnits.season })
    .from(mediaUnits)
    .where(eq(mediaUnits.id, mediaUnitId))
    .get();
  if (!unit) return;
  const list = await db.select().from(studies).where(eq(studies.mediaId, unit.mediaId)).all();
  for (const userId of new Set(list.filter((study) => covers(study, unit)).map((study) => study.userId))) {
    await addToDeck(db, userId, { mediaUnitId }, await getLearningMode(db, userId));
  }
}
