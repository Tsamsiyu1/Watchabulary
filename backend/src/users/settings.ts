import { eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { examTaskTypes, learningModes, users, type ExamTaskType, type LearningMode, type NewCardOrder, type Theme, type ThemeColors } from "../db/schema.js";
import { canLearn, DEFAULT_LEARNING_LANGUAGE, DEFAULT_NATIVE_LANGUAGE, type LearningLanguage, type NativeLanguage } from "../languages.js";

export async function getLearningMode(db: Db, userId: number): Promise<LearningMode> {
  const row = await db
    .select({ learningMode: users.learningMode })
    .from(users)
    .where(eq(users.id, userId))
    .get();

  if (!row) throw new Error(`User ${userId} not found`);
  return row.learningMode;
}

export async function setLearningMode(db: Db, userId: number, mode: LearningMode) {
  if (!learningModes.includes(mode)) {
    throw new Error(`Unknown learning mode: ${mode}`);
  }

  await db.update(users).set({ learningMode: mode }).where(eq(users.id, userId)).run();
}

export async function getNewCardOrder(db: Db, userId: number): Promise<NewCardOrder> {
  return (await db.select({ value: users.newCardOrder }).from(users).where(eq(users.id, userId)).get())?.value ?? "appearance";
}

export async function setNewCardOrder(db: Db, userId: number, value: NewCardOrder) {
  await db.update(users).set({ newCardOrder: value }).where(eq(users.id, userId)).run();
}

export async function getLargePlayer(db: Db, userId: number): Promise<boolean> {
  return (await db.select({ value: users.largePlayer }).from(users).where(eq(users.id, userId)).get())?.value ?? false;
}

export async function setLargePlayer(db: Db, userId: number, value: boolean) {
  await db.update(users).set({ largePlayer: value }).where(eq(users.id, userId)).run();
}

export async function getExamTasks(db: Db, userId: number): Promise<ExamTaskType[]> {
  return (await db.select({ value: users.examTasks }).from(users).where(eq(users.id, userId)).get())?.value ?? [...examTaskTypes];
}

export async function setExamTasks(db: Db, userId: number, value: readonly ExamTaskType[]) {
  await db.update(users).set({ examTasks: examTaskTypes.filter((type) => value.includes(type)) }).where(eq(users.id, userId)).run();
}

/** Mindestens eine Lernmethode, sonst bliebe die Prüfung leer */
export const isExamTasks = (value: unknown): value is ExamTaskType[] =>
  Array.isArray(value) && value.length > 0 && value.every((type) => examTaskTypes.includes(type));

export async function getNewWordRounds(db: Db, userId: number): Promise<boolean> {
  return (await db.select({ value: users.newWordRounds }).from(users).where(eq(users.id, userId)).get())?.value ?? true;
}

export async function setNewWordRounds(db: Db, userId: number, value: boolean) {
  await db.update(users).set({ newWordRounds: value }).where(eq(users.id, userId)).run();
}

export async function getSetupDone(db: Db, userId: number): Promise<boolean> {
  return (await db.select({ value: users.setupDone }).from(users).where(eq(users.id, userId)).get())?.value ?? false;
}

export async function setSetupDone(db: Db, userId: number, value: boolean) {
  await db.update(users).set({ setupDone: value }).where(eq(users.id, userId)).run();
}

export async function getTheme(db: Db, userId: number): Promise<{ theme: Theme; themeColors: ThemeColors | null }> {
  const row = await db.select({ theme: users.theme, themeColors: users.themeColors }).from(users).where(eq(users.id, userId)).get();
  return row ?? { theme: "system", themeColors: null };
}

export async function setTheme(db: Db, userId: number, values: { theme?: Theme; themeColors?: ThemeColors }) {
  await db.update(users).set(values).where(eq(users.id, userId)).run();
}

export async function getProgressPositions(db: Db, userId: number): Promise<boolean> {
  return (await db.select({ value: users.progressPositions }).from(users).where(eq(users.id, userId)).get())?.value ?? true;
}

export async function setProgressPositions(db: Db, userId: number, value: boolean) {
  await db.update(users).set({ progressPositions: value }).where(eq(users.id, userId)).run();
}

/** Nur vollständige Farben als #rrggbb, sie landen im Frontend in CSS-Variablen. */
export function isThemeColors(value: unknown): value is ThemeColors {
  if (typeof value !== "object" || value === null) return false;
  const { background, accent } = value as Record<string, unknown>;
  return [background, accent].every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
}

export interface Languages {
  native: NativeLanguage;
  learning: LearningLanguage;
}

/** Eigene Sprache und Lernsprache, null = noch nicht gewählt */
export async function getChosenLanguages(db: Db, userId: number): Promise<{ native: NativeLanguage | null; learning: LearningLanguage | null }> {
  const row = await db.select({ native: users.nativeLanguage, learning: users.learningLanguage }).from(users).where(eq(users.id, userId)).get();
  return row ?? { native: null, learning: null };
}

/** Wie getChosenLanguages, aber mit den Vorgaben für alle, die noch nicht gewählt haben */
export async function getLanguages(db: Db, userId: number): Promise<Languages> {
  const { native, learning } = await getChosenLanguages(db, userId);
  return { native: native ?? DEFAULT_NATIVE_LANGUAGE, learning: learning ?? DEFAULT_LEARNING_LANGUAGE };
}

export const getLearningLanguage = async (db: Db, userId: number) => (await getLanguages(db, userId)).learning;
export const getNativeLanguage = async (db: Db, userId: number) => (await getLanguages(db, userId)).native;

/**
 * Aktive Lernsprachen, in denen es für den Nutzer etwas zu lernen gibt: Wörter aus importierten Titeln oder aus seinen
 * eigenen Listen. Nur diese bekommt er zur Auswahl.
 */
export async function getAvailableLanguages(db: Db, userId: number, active: readonly LearningLanguage[]): Promise<LearningLanguage[]> {
  const available: LearningLanguage[] = [];
  for (const language of active) {
    const [row] = await db.rows<{ found: number }>(sql`SELECT count(*) AS found FROM (
      SELECT 1 AS one WHERE EXISTS (
        SELECT 1 FROM media m
        JOIN media_units mu ON mu.media_id = m.id
        JOIN subtitles s ON s.media_unit_id = mu.id
        JOIN occurrences o ON o.subtitle_id = s.id
        WHERE m.language = ${language}
      ) OR EXISTS (
        SELECT 1 FROM vocabulary_lists vl JOIN vocabulary_list_words lw ON lw.list_id = vl.id
        WHERE vl.user_id = ${userId} AND vl.language = ${language}
      )
    ) AS words`);
    if (Number(row.found) > 0) available.push(language);
  }
  return available;
}

/** Ohne Lernsprache (null) wird sie gewählt, sobald es etwas zu lernen gibt. */
export async function setLanguages(db: Db, userId: number, { native, learning }: { native: NativeLanguage; learning: LearningLanguage | null }) {
  if (learning && !canLearn(native, learning)) throw new Error("Choose a language to learn that is not your own language");
  await db.update(users).set({ nativeLanguage: native, learningLanguage: learning }).where(eq(users.id, userId)).run();
}

export const MAX_NEW_CARDS_PER_DAY = 500;

export async function getNewCardsPerDay(db: Db, userId: number): Promise<number> {
  return (await db.select({ value: users.newCardsPerDay }).from(users).where(eq(users.id, userId)).get())?.value ?? 20;
}

export async function setNewCardsPerDay(db: Db, userId: number, value: number) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_NEW_CARDS_PER_DAY) {
    throw new Error(`New cards per day: 0 to ${MAX_NEW_CARDS_PER_DAY}`);
  }
  await db.update(users).set({ newCardsPerDay: value }).where(eq(users.id, userId)).run();
}
