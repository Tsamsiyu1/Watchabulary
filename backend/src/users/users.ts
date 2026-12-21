import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, users, type LearningMode } from "../db/schema.js";

export const DEFAULT_USERNAME = "default";

/**
 * Bis der Login über Jellyfin kommt, arbeitet die App mit einem
 * Standardnutzer. Er wird beim ersten Start angelegt.
 */
export function ensureDefaultUser(db: Db): number {
  const existing = db.select({ id: users.id }).from(users).where(eq(users.username, DEFAULT_USERNAME)).get();
  if (existing) return existing.id;

  const [row] = db
    .insert(users)
    .values({ username: DEFAULT_USERNAME, passwordHash: "" })
    .returning({ id: users.id })
    .all();
  return row.id;
}

export const progressStatuses = ["new", "learning", "known", "ignored"] as const;
export type ProgressStatus = (typeof progressStatuses)[number];

/** Setzt den Lernstand einer Form oder Grundform. */
export function setProgress(
  db: Db,
  userId: number,
  kind: LearningMode,
  id: number,
  status: ProgressStatus,
) {
  const column = kind === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const existing = db
    .select({ id: learningProgress.id })
    .from(learningProgress)
    .where(and(eq(learningProgress.userId, userId), eq(column, id)))
    .get();

  if (existing) {
    db.update(learningProgress)
      .set({ status, lastSeenAt: new Date() })
      .where(eq(learningProgress.id, existing.id))
      .run();
    return;
  }

  db.insert(learningProgress)
    .values({
      userId,
      formId: kind === "form" ? id : null,
      lemmaId: kind === "lemma" ? id : null,
      status,
      lastSeenAt: new Date(),
    })
    .run();
}
