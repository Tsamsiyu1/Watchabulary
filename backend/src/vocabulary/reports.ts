import { and, desc, eq, inArray } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, occurrences, subtitles, users, wordForms, wordReports, type ReportReason } from "../db/schema.js";

/** Meldungen von Nutzern: Mit diesem Wort stimmt etwas nicht. Admins sehen sie unter „Needs attention“. */
export interface WordReport {
  id: number;
  user: string;
  reason: ReportReason;
  note: string;
  createdAt: Date;
  /** Der Satz auf der Karte, null wenn es ihn nicht mehr gibt */
  example: { occurrenceId: number; text: string; positionStart: number; positionEnd: number } | null;
}

export const MAX_NOTE = 500;

/** Meldet das Wort einer Karte. Eine frühere Meldung desselben Nutzers wird ersetzt. false, wenn es die Karte nicht gibt. */
export async function reportWord(
  db: Db,
  userId: number,
  progressId: number,
  { reason, note, subtitleId, positionStart }: { reason: ReportReason; note: string; subtitleId?: number; positionStart?: number },
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const card = await tx
      .select({ lemmaId: learningProgress.lemmaId, formLemmaId: wordForms.lemmaId })
      .from(learningProgress)
      .leftJoin(wordForms, eq(learningProgress.formId, wordForms.id))
      .where(and(eq(learningProgress.id, progressId), eq(learningProgress.userId, userId)))
      .get();
    const lemmaId = card?.lemmaId ?? card?.formLemmaId;
    if (!lemmaId) return false;

    // Nur ein Satz, in dem das Wort wirklich an dieser Stelle steht
    const place =
      subtitleId === undefined || positionStart === undefined
        ? undefined
        : await tx
            .select({ subtitleId: occurrences.subtitleId, positionStart: occurrences.positionStart })
            .from(occurrences)
            .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
            .where(and(eq(wordForms.lemmaId, lemmaId), eq(occurrences.subtitleId, subtitleId), eq(occurrences.positionStart, positionStart)))
            .get();

    await tx.delete(wordReports).where(and(eq(wordReports.userId, userId), eq(wordReports.lemmaId, lemmaId))).run();
    await tx
      .insert(wordReports)
      .values({ userId, lemmaId, reason, note: note.trim(), subtitleId: place?.subtitleId ?? null, positionStart: place?.positionStart ?? null })
      .run();
    return true;
  });
}

export async function reportsFor(db: Db, lemmaIds: number[]): Promise<Map<number, WordReport[]>> {
  const reports = new Map<number, WordReport[]>();
  if (!lemmaIds.length) return reports;
  const rows = await db
    .select({
      id: wordReports.id,
      lemmaId: wordReports.lemmaId,
      name: users.name,
      username: users.username,
      reason: wordReports.reason,
      note: wordReports.note,
      createdAt: wordReports.createdAt,
      occurrenceId: occurrences.id,
      text: subtitles.text,
      positionStart: occurrences.positionStart,
      positionEnd: occurrences.positionEnd,
    })
    .from(wordReports)
    .innerJoin(users, eq(wordReports.userId, users.id))
    .leftJoin(subtitles, eq(wordReports.subtitleId, subtitles.id))
    .leftJoin(occurrences, and(eq(occurrences.subtitleId, wordReports.subtitleId), eq(occurrences.positionStart, wordReports.positionStart)))
    .where(inArray(wordReports.lemmaId, lemmaIds))
    .orderBy(desc(wordReports.id))
    .all();
  for (const { lemmaId, name, username, occurrenceId, text, positionStart, positionEnd, ...report } of rows) {
    const example = occurrenceId !== null && text !== null && positionStart !== null && positionEnd !== null ? { occurrenceId, text, positionStart, positionEnd } : null;
    reports.set(lemmaId, [...(reports.get(lemmaId) ?? []), { ...report, user: name || username, example }]);
  }
  return reports;
}

export async function dismissReports(db: Db, lemmaIds: number[]): Promise<void> {
  await db.delete(wordReports).where(inArray(wordReports.lemmaId, lemmaIds)).run();
}
