import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningModes, users, type LearningMode, type NewCardOrder, type Theme, type ThemeColors } from "../db/schema.js";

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

export async function getTheme(db: Db, userId: number): Promise<{ theme: Theme; themeColors: ThemeColors | null }> {
  const row = await db.select({ theme: users.theme, themeColors: users.themeColors }).from(users).where(eq(users.id, userId)).get();
  return row ?? { theme: "system", themeColors: null };
}

export async function setTheme(db: Db, userId: number, values: { theme?: Theme; themeColors?: ThemeColors }) {
  await db.update(users).set(values).where(eq(users.id, userId)).run();
}

/** Nur vollständige Farben als #rrggbb, sie landen im Frontend in CSS-Variablen. */
export function isThemeColors(value: unknown): value is ThemeColors {
  if (typeof value !== "object" || value === null) return false;
  const { background, accent } = value as Record<string, unknown>;
  return [background, accent].every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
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
