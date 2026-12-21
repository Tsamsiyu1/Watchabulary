import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningModes, users, type LearningMode } from "../db/schema.js";

export function getLearningMode(db: Db, userId: number): LearningMode {
  const row = db
    .select({ learningMode: users.learningMode })
    .from(users)
    .where(eq(users.id, userId))
    .get();

  if (!row) throw new Error(`Nutzer ${userId} nicht gefunden`);
  return row.learningMode;
}

export function setLearningMode(db: Db, userId: number, mode: LearningMode) {
  if (!learningModes.includes(mode)) {
    throw new Error(`Unbekannter Lernmodus: ${mode}`);
  }

  db.update(users).set({ learningMode: mode }).where(eq(users.id, userId)).run();
}

export const MAX_NEW_CARDS_PER_DAY = 500;

export function getNewCardsPerDay(db: Db, userId: number): number {
  return db.select({ value: users.newCardsPerDay }).from(users).where(eq(users.id, userId)).get()?.value ?? 20;
}

export function setNewCardsPerDay(db: Db, userId: number, value: number) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_NEW_CARDS_PER_DAY) {
    throw new Error(`Neue Karten pro Tag: 0 bis ${MAX_NEW_CARDS_PER_DAY}`);
  }
  db.update(users).set({ newCardsPerDay: value }).where(eq(users.id, userId)).run();
}
