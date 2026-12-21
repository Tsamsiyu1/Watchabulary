import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, type LearningMode } from "../db/schema.js";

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
