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
