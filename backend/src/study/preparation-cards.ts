import { and, eq, isNotNull } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, type LearningMode } from "../db/schema.js";
import { getPreparationTargets } from "../vocabulary/comprehension.js";

/**
 * Karten zur Vorbereitung auf eine Folge: die Wörter, die dort am meisten bringen, das wichtigste zuerst.
 * Ist eines verstanden, rückt das nächste nach, neue aber nur bis zum Tageslimit.
 *
 * Wie im JLPT-Modus bekommen neue Wörter einen Eintrag mit Status "new" und kommen erst mit der ersten Antwort
 * in den allgemeinen Trainer.
 */
export async function preparationCards(db: Db, userId: number, mode: LearningMode, mediaUnitId: number): Promise<number[]> {
  const targets = await getPreparationTargets(db, userId, mode, mediaUnitId);
  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const load = async () =>
    new Map(
      (
        await db
          .select({ id: learningProgress.id, target })
          .from(learningProgress)
          .where(and(eq(learningProgress.userId, userId), isNotNull(target)))
          .all()
      ).map((row) => [row.target!, row.id]),
    );

  let cards = await load();
  const missing = targets.filter((id) => !cards.has(id));
  if (missing.length) {
    await db
      .insert(learningProgress)
      .values(missing.map((id) => ({ userId, ...(mode === "form" ? { formId: id } : { lemmaId: id }), status: "new" })))
      .onConflictDoNothing()
      .run();
    cards = await load();
  }
  return targets.flatMap((id) => cards.get(id) ?? []);
}
