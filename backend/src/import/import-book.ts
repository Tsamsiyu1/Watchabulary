import { createHash } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { BOOK, BOOK_UNIT, media, mediaCovers, mediaUnits, studies } from "../db/schema.js";
import type { BookCover, Book } from "../lib/books/types.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { TextAnalyzer } from "../lib/analyzer.js";
import type { LearningLanguage } from "../languages.js";
import { isLineIn, isWrittenIn } from "../lib/text-language.js";
import { libraryForImport } from "../media/libraries.js";
import { syncUnit } from "../study/studies.js";
import { chunks, WrongLanguageError, writeLines, type TextLine } from "./import-subtitles.js";

export interface ImportBookInput {
  book: Book;
  /** Gehen den Angaben in der Datei vor */
  title?: string | null;
  author?: string | null;
  /** Wenn die Datei kein Titelbild hat */
  cover?: BookCover | null;
  /** ID in BookOrbit, daran wird das Buch auch unter anderem Titel wiedererkannt */
  bookorbitId?: number | null;
  /** Nur für neue Bücher, ein ersetztes bleibt, wo es ist */
  libraryId?: number;
  /** Vorhandenes Buch ersetzen statt abzubrechen */
  replace?: boolean;
}

export interface ImportBookResult {
  mediaId: number;
  title: string;
  chapterCount: number;
  sentenceCount: number;
  newLemmaCount: number;
}

export class BookConflictError extends Error {
  constructor(
    readonly mediaId: number,
    title: string,
  ) {
    super(`“${title}” has already been imported`);
  }
}

/**
 * Speichert ein Buch: jedes Kapitel wie eine Folge, jeder Satz wie eine Untertitelzeile. Beim Ersetzen bleibt das Buch
 * mit seiner ID bestehen, und wer ein Kapitel lernt, lernt danach das mit derselben Nummer.
 */
export async function importBook(db: Db, tokenizer: TextAnalyzer, dictionary: Dictionary | null, input: ImportBookInput): Promise<ImportBookResult> {
  const { book, bookorbitId = null } = input;
  const title = input.title?.trim() || book.title?.trim() || "Untitled book";
  const author = input.author?.trim() || book.author?.trim() || null;
  const cover = book.cover ?? input.cover ?? null;

  const { language } = tokenizer;
  // Sätze in anderer Schrift und Kapitel, die nur daraus bestehen (z. B. das Impressum), überspringen
  const chapters = book.chapters
    .map((chapter) => ({ title: chapter.title, lines: toLines(chapter.sentences.filter((sentence) => isLineIn(language, sentence))) }))
    .filter((chapter) => chapter.lines.length > 0);
  if (!isWrittenIn(language, chapters.flatMap((chapter) => chapter.lines.map((line) => line.text)))) {
    throw new WrongLanguageError(language, "This book contains");
  }

  // Vorab prüfen, die Analyse eines ganzen Buchs dauert
  const known = await findBook(db, language, title, bookorbitId);
  if (known && !input.replace) throw new BookConflictError(known.id, known.title);

  const result = await writeLines(db, tokenizer, dictionary, { parts: chapters.map((c) => c.lines), readings: book.readings }, async (tx) => {
    const existing = await findBook(tx, language, title, bookorbitId);
    if (existing && !input.replace) throw new BookConflictError(existing.id, existing.title);

    const details = { author, bookorbitId: bookorbitId ?? existing?.bookorbitId ?? null, coverVersion: cover && versionOf(cover) };
    const mediaId = existing
      ? existing.id
      : (await tx.insert(media).values({ title, type: BOOK, libraryId: await libraryForImport(tx, BOOK, input.libraryId), language, ...details }).returning({ id: media.id }).get())!.id;
    const studied = existing ? await studiedChapters(tx, mediaId) : [];
    if (existing) {
      await tx.update(media).set(details).where(eq(media.id, mediaId)).run();
      await tx.delete(mediaUnits).where(eq(mediaUnits.mediaId, mediaId)).run();
      await tx.delete(mediaCovers).where(eq(mediaCovers.mediaId, mediaId)).run();
    }
    if (cover) {
      await tx.insert(mediaCovers).values({ mediaId, contentType: cover.contentType, data: Buffer.from(cover.data).toString("base64") }).run();
    }

    const unitIds: number[] = [];
    for (const batch of chunks(chapters)) {
      const rows = await tx
        .insert(mediaUnits)
        .values(batch.map((chapter, index) => ({ mediaId, type: BOOK_UNIT, number: unitIds.length + index + 1, title: chapter.title })))
        .returning({ id: mediaUnits.id })
        .all();
      unitIds.push(...rows.map((row) => row.id));
    }
    for (const { number, study } of studied) {
      const mediaUnitId = unitIds[number - 1];
      if (mediaUnitId) await tx.insert(studies).values({ ...study, mediaUnitId }).run();
    }
    return { mediaId, unitIds };
  });
  for (const unitId of result.unitIds) await syncUnit(db, unitId);

  return {
    mediaId: result.mediaId,
    title: known?.title ?? title,
    chapterCount: chapters.length,
    sentenceCount: result.subtitleCount,
    newLemmaCount: result.newLemmaCount,
  };
}

/** Ein Buch hat keine Zeiten, dort steht die Nummer des Satzes (siehe db/schema.ts). */
const toLines = (sentences: string[]): TextLine[] =>
  sentences.map((text, index) => ({ number: index + 1, startTime: index + 1, endTime: index + 1, text }));

const versionOf = (cover: BookCover) => createHash("sha256").update(cover.data).digest("hex").slice(0, 12);

async function findBook(db: Db, language: LearningLanguage, title: string, bookorbitId: number | null) {
  const find = (where: ReturnType<typeof eq>) =>
    db
      .select({ id: media.id, title: media.title, bookorbitId: media.bookorbitId })
      .from(media)
      .where(and(eq(media.type, BOOK), eq(media.language, language), where))
      .get();
  return (bookorbitId === null ? undefined : await find(eq(media.bookorbitId, bookorbitId))) ?? (await find(eq(media.title, title)));
}

/** Einzeln gelernte Kapitel mit ihrer Nummer */
async function studiedChapters(db: Db, mediaId: number) {
  const rows = await db
    .select({ number: mediaUnits.number, study: studies })
    .from(studies)
    .innerJoin(mediaUnits, eq(studies.mediaUnitId, mediaUnits.id))
    .where(and(eq(mediaUnits.mediaId, mediaId), isNotNull(mediaUnits.number)))
    .all();
  return rows.map(({ number, study: { id: _, ...study } }) => ({ number: number!, study }));
}
