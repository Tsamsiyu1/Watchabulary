import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.js";
import {
  kanji,
  lemmaKanji,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  occurrences,
  studies,
  subtitles,
  wordForms,
} from "../db/schema.js";
import { LANGUAGE_NAMES, type LearningLanguage } from "../languages.js";
import type { TextAnalyzer, TextUnit } from "../lib/analyzer.js";
import type { Dictionary, DictionaryEntry } from "../lib/japanese/dictionary.js";
import { isLineIn, isWrittenIn } from "../lib/text-language.js";
import { applyCorrections, loadCorrections } from "../vocabulary/apply-corrections.js";
import { libraryForImport } from "../media/libraries.js";
import { syncUnit } from "../study/studies.js";
import { cleanSubtitleText } from "../lib/subtitles/clean.js";
import { parseSubtitles, type SubtitleFormat } from "../lib/subtitles/parse.js";

export interface ImportSubtitlesInput {
  /** Inhalt der Untertiteldatei (SRT, WebVTT oder ASS/SSA) */
  content: string;
  /** Wird sonst am Inhalt erkannt */
  format?: SubtitleFormat;
  /** Die Sprache gibt der Tokenizer vor */
  media: { title: string; type: string; /** Nur für neue Titel, vorhandene bleiben, wo sie sind. Ohne Angabe die Bibliothek zu `type`. */ libraryId?: number };
  unit: { type: string; season?: number | null; number?: number | null; title?: string | null };
  /** Vorhandene Episode ersetzen statt abzubrechen */
  replace?: boolean;
}

export interface ImportSubtitlesResult {
  mediaId: number;
  mediaUnitId: number;
  subtitleCount: number;
  occurrenceCount: number;
  newLemmaCount: number;
  formCount: number;
}

/** Die Datei enthält keinen Text in der erwarteten Sprache. */
export class WrongLanguageError extends Error {
  constructor(language: LearningLanguage, what = "These subtitles contain") {
    super(`${what} no ${LANGUAGE_NAMES[language]} text`);
  }
}

export class ImportConflictError extends Error {
  constructor(readonly mediaUnitId: number) {
    super(
      `This episode has already been imported (media_unit ${mediaUnitId}). ` +
        `Use "replace" to import it again.`,
    );
  }
}

/** Eine Zeile Text, so wie sie gespeichert werden soll */
export interface TextLine {
  number: number;
  startTime: number;
  endTime: number;
  text: string;
}

interface PreparedLine extends TextLine {
  /** Platz der Folge bzw. des Kapitels in `parts` */
  part: number;
  units: TextUnit[];
}

const lemmaKey = (baseForm: string, pos: string) => `${pos}\u0000${baseForm}`;
const HAN = /\p{Script=Han}/u;
const CHUNK = 500;

/**
 * Importiert eine Untertiteldatei: Untertitel, Grundformen (mit Bedeutungen
 * und Lesung aus dem Wörterbuch), konkrete Formen und ihre Vorkommen.
 *
 * Ablauf: Analyse und Wörterbuch-Lookups laufen vorab (asynchron),
 * geschrieben wird danach in einer einzigen Transaktion. Bricht etwas ab,
 * bleibt die Datenbank unverändert.
 */
export async function importSubtitles(
  db: Db,
  tokenizer: TextAnalyzer,
  dictionary: Dictionary | null,
  input: ImportSubtitlesInput,
): Promise<ImportSubtitlesResult> {
  const result = await writeSubtitles(db, tokenizer, dictionary, input, async (tx) => {
    const mediaId = await upsertMedia(tx, { ...input.media, language: tokenizer.language });

    const existingUnit = await findMediaUnit(tx, mediaId, input.unit);
    // Wer die Folge lernt, lernt auch die ersetzte
    const studied = existingUnit ? await tx.select().from(studies).where(eq(studies.mediaUnitId, existingUnit)).all() : [];
    if (existingUnit) {
      if (!input.replace) throw new ImportConflictError(existingUnit);
      await tx.delete(mediaUnits).where(eq(mediaUnits.id, existingUnit)).run();
    }

    const [unitRow] = await tx
      .insert(mediaUnits)
      .values({
        mediaId,
        type: input.unit.type,
        season: input.unit.season ?? null,
        number: input.unit.number ?? null,
        title: input.unit.title ?? null,
      })
      .returning({ id: mediaUnits.id })
      .all();
    for (const { id: _, ...study } of studied) await tx.insert(studies).values({ ...study, mediaUnitId: unitRow.id }).run();
    return { mediaId, unitId: unitRow.id };
  });
  await syncUnit(db, result.mediaUnitId);
  return result;
}

/**
 * Tauscht die Untertitel einer Episode aus. Die Episode selbst bleibt mit ID,
 * Bildern und Jellyfin-Verknüpfung bestehen, der Lernstand hängt an den Wörtern.
 * Gibt null zurück, wenn es die Episode nicht gibt.
 */
export async function replaceSubtitles(
  db: Db,
  tokenizer: TextAnalyzer,
  dictionary: Dictionary | null,
  mediaUnitId: number,
  content: string,
): Promise<ImportSubtitlesResult | null> {
  const find = async (from: Db) =>
    await from.select({ mediaId: mediaUnits.mediaId }).from(mediaUnits).where(eq(mediaUnits.id, mediaUnitId)).get();
  if (!(await find(db))) return null;

  const result = await writeSubtitles(db, tokenizer, dictionary, { content }, async (tx, lineCount) => {
    // Eine unbrauchbare Datei darf die vorhandenen Untertitel nicht löschen
    if (lineCount === 0) throw new WrongLanguageError(tokenizer.language);
    const unit = await find(tx);
    if (!unit) throw new Error("This episode was deleted in the meantime");
    await tx.delete(subtitles).where(eq(subtitles.mediaUnitId, mediaUnitId)).run();
    return { mediaId: unit.mediaId, unitId: mediaUnitId };
  });
  await syncUnit(db, mediaUnitId);
  return result;
}

/** Analysiert die Datei und schreibt sie in die Episode, die `target` liefert. */
async function writeSubtitles(
  db: Db,
  tokenizer: TextAnalyzer,
  dictionary: Dictionary | null,
  input: Pick<ImportSubtitlesInput, "content" | "format">,
  target: (tx: Db, lineCount: number) => Promise<{ mediaId: number; unitId: number }>,
): Promise<ImportSubtitlesResult> {
  const furiganaReadings = new Map<string, string>();
  const lines: TextLine[] = [];

  for (const cue of parseSubtitles(input.content, input.format)) {
    const cleaned = cleanSubtitleText(cue.text, tokenizer.language);
    // Zeilen in anderer Schrift (z. B. Romaji oder Übersetzungen) überspringen
    if (!isLineIn(tokenizer.language, cleaned.text)) continue;

    for (const { base, reading } of cleaned.furigana) {
      if (!furiganaReadings.has(base)) furiganaReadings.set(base, reading);
    }

    lines.push({ number: cue.number, startTime: cue.startTime, endTime: cue.endTime, text: cleaned.text });
  }

  // Deutsche Untertitel haben dieselbe Schrift wie englische. Bei Japanisch genügt die Prüfung je Zeile.
  if (tokenizer.language !== "ja" && lines.length > 0 && !isWrittenIn(tokenizer.language, lines.map((line) => line.text))) {
    throw new WrongLanguageError(tokenizer.language);
  }

  const { unitIds, ...result } = await writeLines(db, tokenizer, dictionary, { parts: [lines], readings: furiganaReadings }, async (tx) => {
    const { mediaId, unitId } = await target(tx, lines.length);
    return { mediaId, unitIds: [unitId] };
  });
  return { ...result, mediaUnitId: unitIds[0] };
}

/** So viele Zeilen zerlegt ein Import am Stück, danach kommen andere Anfragen an die Reihe */
const LINES_AT_ONCE = 100;

/**
 * Zerlegt Zeilen in Wörter und schreibt sie samt neuen Grundformen, Formen und Vorkommen. `parts` sind die Zeilen je
 * Folge oder Kapitel, `target` liefert dazu die IDs in derselben Reihenfolge.
 */
export async function writeLines(
  db: Db,
  tokenizer: TextAnalyzer,
  dictionary: Dictionary | null,
  { parts, readings }: { parts: TextLine[][]; /** Lesungen aus Furigana */ readings: Map<string, string> },
  target: (tx: Db) => Promise<{ mediaId: number; unitIds: number[] }>,
): Promise<Omit<ImportSubtitlesResult, "mediaUnitId"> & { unitIds: number[] }> {
  const { language } = tokenizer;
  // 1. Tokenisieren
  const corrections = await loadCorrections(db, language);
  const prepared: PreparedLine[] = [];
  for (const [part, lines] of parts.entries()) {
    for (const line of lines) {
      prepared.push({ ...line, part, units: applyCorrections(tokenizer, line.text, tokenizer.tokenize(line.text).units, corrections) });
      if (prepared.length % LINES_AT_ONCE === 0) await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // 2. Neue Grundformen im Wörterbuch nachschlagen
  const wanted = new Map<string, { baseForm: string; pos: string; reading: string | null; dictionaryForm: string | null }>();
  for (const subtitle of prepared) {
    for (const unit of subtitle.units) {
      const key = lemmaKey(unit.baseForm, unit.pos);
      if (!wanted.has(key)) {
        wanted.set(key, { baseForm: unit.baseForm, pos: unit.pos, reading: unit.reading, dictionaryForm: unit.dictionaryForm });
      }
    }
  }

  const existing = new Set(
    (await selectLemmas(db, language, [...wanted.values()])).map((l) => lemmaKey(l.baseForm, l.pos)),
  );
  const missing = [...wanted.entries()].filter(([key]) => !existing.has(key));

  const lookups = new Map<string, DictionaryEntry | null>();
  if (dictionary) {
    for (const [key, { baseForm, pos, ...hint }] of missing) {
      lookups.set(key, await dictionary.lookup(baseForm, pos, hint));
    }
  }

  // 3. Alles in einer Transaktion schreiben
  return await db.transaction(async (tx) => {
    const { mediaId, unitIds } = await target(tx);

    // Untertitel
    const subtitleIds: number[] = [];
    for (const batch of chunks(prepared)) {
      const rows = await tx
        .insert(subtitles)
        .values(
          batch.map((s) => ({
            mediaUnitId: unitIds[s.part],
            number: s.number,
            startTime: s.startTime,
            endTime: s.endTime,
            text: s.text,
          })),
        )
        .returning({ id: subtitles.id })
        .all();
      subtitleIds.push(...rows.map((r) => r.id));
    }

    // Grundformen inkl. Bedeutungen und Kanji
    for (const [key, { baseForm, pos, reading, dictionaryForm }] of missing) {
      const entry = lookups.get(key) ?? null;
      // Lesung aus dem Kontext (UniDic) zuerst, dann Wörterbuch, dann Furigana
      await insertLemma(tx, { language, baseForm, pos, dictionaryForm, reading: reading ?? entry?.reading ?? readings.get(baseForm) ?? null }, entry);
    }

    const lemmaIds = new Map(
      (await selectLemmas(tx, language, [...wanted.values()])).map((l) => [lemmaKey(l.baseForm, l.pos), l.id]),
    );

    // Formen
    const formValues = new Map<string, { lemmaId: number; surface: string; grammar: string[] }>();
    for (const subtitle of prepared) {
      for (const unit of subtitle.units) {
        const lemmaId = lemmaIds.get(lemmaKey(unit.baseForm, unit.pos))!;
        formValues.set(`${lemmaId}\u0000${unit.surface}`, {
          lemmaId,
          surface: unit.surface,
          grammar: unit.grammar,
        });
      }
    }

    for (const batch of chunks([...formValues.values()])) {
      await tx.insert(wordForms).values(batch).onConflictDoNothing().run();
    }

    const formIds = new Map<string, number>();
    for (const batch of chunks([...formValues.values()])) {
      const rows = await tx
        .select({ id: wordForms.id, lemmaId: wordForms.lemmaId, surface: wordForms.surface })
        .from(wordForms)
        .where(
          sql.join(
            batch.map(
              (f) => sql`(${wordForms.lemmaId} = ${f.lemmaId} AND ${wordForms.surface} = ${f.surface})`,
            ),
            sql` OR `,
          ),
        )
        .all();
      for (const row of rows) formIds.set(`${row.lemmaId}\u0000${row.surface}`, row.id);
    }

    // Vorkommen
    const occurrenceValues = prepared.flatMap((subtitle, index) =>
      subtitle.units.map((unit) => ({
        formId: formIds.get(
          `${lemmaIds.get(lemmaKey(unit.baseForm, unit.pos))}\u0000${unit.surface}`,
        )!,
        subtitleId: subtitleIds[index],
        positionStart: unit.start,
        positionEnd: unit.end,
      })),
    );

    for (const batch of chunks(occurrenceValues)) {
      await tx.insert(occurrences).values(batch).run();
    }

    return {
      mediaId,
      unitIds,
      subtitleCount: prepared.length,
      occurrenceCount: occurrenceValues.length,
      newLemmaCount: missing.length,
      formCount: formValues.size,
    };
  });
}

async function upsertMedia(tx: Db, { libraryId, ...input }: ImportSubtitlesInput["media"] & { language: LearningLanguage }): Promise<number> {
  const found = await tx
    .select({ id: media.id })
    .from(media)
    .where(and(eq(media.title, input.title), eq(media.type, input.type), eq(media.language, input.language)))
    .get();
  if (found) return found.id;

  const [row] = await tx
    .insert(media)
    .values({ ...input, libraryId: await libraryForImport(tx, input.type, libraryId) })
    .returning({ id: media.id })
    .all();
  return row.id;
}

async function findMediaUnit(tx: Db, mediaId: number, unit: ImportSubtitlesInput["unit"]): Promise<number | null> {
  const eqOrNull = (column: typeof mediaUnits.season | typeof mediaUnits.number, value: number | null | undefined): SQL =>
    value == null ? isNull(column) : eq(column, value);

  const found = await tx
    .select({ id: mediaUnits.id })
    .from(mediaUnits)
    .where(
      and(
        eq(mediaUnits.mediaId, mediaId),
        eqOrNull(mediaUnits.season, unit.season),
        eqOrNull(mediaUnits.number, unit.number),
      ),
    )
    .get();
  return found?.id ?? null;
}

/** Legt eine Grundform mit Bedeutungen und Kanji an. Gibt es sie schon, bleibt sie, wie sie ist. */
export async function insertLemma(
  tx: Db,
  word: Pick<typeof lemmas.$inferInsert, "language" | "baseForm" | "pos" | "reading" | "dictionaryForm">,
  entry: Pick<DictionaryEntry, "meanings" | "jmdictId"> | null,
): Promise<void> {
  const row = await tx
    .insert(lemmas)
    .values({ ...word, jmdictId: entry?.jmdictId ?? null })
    .onConflictDoNothing()
    .returning({ id: lemmas.id })
    .get();
  if (!row) return;

  if (entry?.meanings.length) {
    await tx.insert(lemmaMeanings)
      .values(entry.meanings.map((m, position) => ({ lemmaId: row.id, language: m.language, meaning: m.text, position })))
      .onConflictDoNothing()
      .run();
  }
  await insertKanji(tx, row.id, word.baseForm);
}

async function insertKanji(tx: Db, lemmaId: number, baseForm: string) {
  const characters = [...baseForm];
  for (const [position, character] of characters.entries()) {
    if (!HAN.test(character)) continue;

    await tx.insert(kanji).values({ character }).onConflictDoNothing().run();
    const row = (await tx.select({ id: kanji.id }).from(kanji).where(eq(kanji.character, character)).get())!;
    await tx.insert(lemmaKanji)
      .values({ lemmaId, kanjiId: row.id, position })
      .onConflictDoNothing()
      .run();
  }
}

type LemmaRef = { baseForm: string; pos: string };

function lemmaFilter(refs: LemmaRef[]) {
  const baseForms = [...new Set(refs.map((r) => r.baseForm))];
  return inArray(lemmas.baseForm, baseForms);
}

export async function selectLemmas(db: Db, language: LearningLanguage, refs: LemmaRef[]) {
  const result: { id: number; baseForm: string; pos: string; reading: string | null }[] = [];
  for (const batch of chunks(refs)) {
    result.push(
      ...(await db
        .select({ id: lemmas.id, baseForm: lemmas.baseForm, pos: lemmas.pos, reading: lemmas.reading })
        .from(lemmas)
        .where(and(eq(lemmas.language, language), lemmaFilter(batch)))
        .all()),
    );
  }
  return result;
}

export function* chunks<T>(items: T[], size = CHUNK): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) {
    yield items.slice(i, i + size);
  }
}
