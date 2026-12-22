import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, type LearningMode } from "../db/schema.js";
import { stageOf, type Stage } from "../vocabulary/learnable.js";

export const progressStatuses = ["new", "learning", "known", "ignored"] as const;
export type ProgressStatus = (typeof progressStatuses)[number];

/** Setzt den Lernstand einer Form oder Grundform. Gibt die neue Lernstufe zurück. */
export async function setProgress(
  db: Db,
  userId: number,
  kind: LearningMode,
  id: number,
  status: ProgressStatus,
): Promise<Stage> {
  const column = kind === "form" ? learningProgress.formId : learningProgress.lemmaId;
  await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: learningProgress.id, addedAt: learningProgress.addedAt })
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), eq(column, id)))
      .get();

    if (existing) {
      await tx.update(learningProgress)
        .set({
          status,
          lastSeenAt: new Date(),
          // Erstes Mal "lernen": ab jetzt im Vokabeltrainer
          ...(status === "learning" && !existing.addedAt ? { addedAt: new Date() } : {}),
        })
        .where(eq(learningProgress.id, existing.id))
        .run();
      return;
    }

    await tx.insert(learningProgress)
      .values({
        userId,
        formId: kind === "form" ? id : null,
        lemmaId: kind === "lemma" ? id : null,
        status,
        lastSeenAt: new Date(),
        addedAt: status === "learning" ? new Date() : null,
      })
      .run();
  });
  const row = await db
    .select({ stage: stageOf(learningProgress.status, learningProgress.card) })
    .from(learningProgress)
    .where(and(eq(learningProgress.userId, userId), eq(column, id)))
    .get();
  return row?.stage ?? "new";
}
