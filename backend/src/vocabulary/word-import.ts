import { and, asc, eq, inArray } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, occurrences, subtitles, wordForms } from "../db/schema.js";
import { pickMeanings, type LearningLanguage, type NativeLanguage } from "../languages.js";
import type { ToolsFor } from "../lib/language-tools.js";
import { settleWords } from "./ai-words.js";
import { CorrectionError, correctWord } from "./corrections.js";
import { dismissReports } from "./reports.js";
import type { WordChange, WordFile, WordKey, WordReassignment } from "./word-file.js";

/** So viele Einträge zeigt die Vorschau je Liste höchstens */
export const IMPORT_SHOWN = 200;

/** unknown: das Wort gibt es hier nicht, changed: inzwischen von Hand geändert, places: die Sätze gibt es so nicht mehr */
export type SkipReason = "unknown" | "changed" | "places";

export interface ImportedChange {
  baseForm: string;
  action: "change" | "remove" | "restore" | "reassign";
  /** Lesung und Bedeutungen, null = unverändert. Bei "reassign" das falsche und das richtige Wort. */
  reading: { before: string | null; after: string | null } | null;
  meanings: { before: string[]; after: string[] } | null;
  /** Nur bei "reassign" */
  target: string | null;
  places: number;
  note: string | null;
}

export interface WordImportResult {
  applied: boolean;
  /** Wörter mit neuer Lesung oder Bedeutung */
  changed: number;
  removed: number;
  restored: number;
  /** Fundstellen, die zu einem anderen Wort kommen */
  moved: number;
  unchanged: number;
  /** So viele Wörter haben auf eine KI gewartet und sind damit geprüft, auch unveränderte */
  answered: number;
  skipped: Record<SkipReason, number>;
  changes: ImportedChange[];
  skippedWords: { baseForm: string; reason: SkipReason }[];
}

type Word = typeof lemmas.$inferSelect;
type Meanings = Map<string, string[]>;

const keyOf = ({ language, baseForm, pos }: WordKey) => `${language}\u0000${pos}\u0000${baseForm}`;
const same = (a: readonly string[], b: readonly string[]) => JSON.stringify(a) === JSON.stringify(b);
const clean = (texts: readonly string[]) => [...new Set(texts.map((text) => text.trim()).filter(Boolean))];

/** Beendet die Transaktion der Vorschau, ohne etwas zu speichern */
class Preview extends Error {}

/**
 * Übernimmt Änderungen aus einer Datei. Ohne `apply` läuft alles genauso ab und wird danach zurückgenommen, die Vorschau
 * zeigt also, was wirklich passiert. Neue Wörter legt nur "reassign" an, der Lernstand bleibt immer erhalten.
 *
 * Mit `settle` warten die Wörter danach nicht mehr auf eine KI: bei Korrekturen alle, die darin stehen, bei einem Export
 * nur die geänderten, denn er enthält auch alles, was niemand geprüft hat.
 */
export async function importWords(
  db: Db,
  toolsFor: ToolsFor,
  file: WordFile,
  { apply, settle }: { apply: boolean; settle?: NativeLanguage },
): Promise<WordImportResult> {
  // Vor der Transaktion, das Laden kann dauern
  const tools = new Map<LearningLanguage, Awaited<ReturnType<ToolsFor>>>();
  for (const { language } of file.reassignments) if (!tools.has(language)) tools.set(language, await toolsFor(language));

  const result: WordImportResult = {
    applied: apply,
    changed: 0,
    removed: 0,
    restored: 0,
    moved: 0,
    unchanged: 0,
    answered: 0,
    skipped: { unknown: 0, changed: 0, places: 0 },
    changes: [],
    skippedWords: [],
  };
  const skip = (baseForm: string, reason: SkipReason, count = 1) => {
    result.skipped[reason] += count;
    if (result.skippedWords.length < IMPORT_SHOWN) result.skippedWords.push({ baseForm, reason });
  };
  const show = (change: Partial<ImportedChange> & Pick<ImportedChange, "baseForm" | "action">, note?: string) => {
    if (result.changes.length < IMPORT_SHOWN) result.changes.push({ reading: null, meanings: null, target: null, places: 0, ...change, note: note || null });
  };

  /** Wörter, für die diese Datei gilt, auch wenn sie nichts mehr ändert */
  const settled = new Set<number>();

  try {
    await db.transaction(async (tx) => {
      // `previous` meint den Stand vor dem Import, nicht den nach der ersten Korrektur
      const before = await loadMeanings(tx);
      for (const item of file.reassignments) {
        const word = await findWord(tx, item);
        if (!word) {
          skip(item.baseForm, "unknown");
          continue;
        }
        const { moved, done, missing } = await reassign(tx, tools.get(item.language)!, word, item);
        result.moved += moved;
        if (missing) skip(item.baseForm, "places", missing);
        else {
          settled.add(word.id);
          if (!moved && done) result.unchanged++;
        }
        if (moved) show({ baseForm: item.baseForm, action: "reassign", target: item.target.baseForm, places: moved }, item.note);
      }

      const words = new Map((await tx.select().from(lemmas).all()).map((word) => [keyOf(word), word]));
      const current = file.reassignments.length ? await loadMeanings(tx) : before;
      const reported: number[] = [];
      for (const item of file.changes) {
        const word = words.get(keyOf(item));
        if (!word) {
          skip(item.baseForm, "unknown");
          continue;
        }
        const plan = planChange(item, word, current.get(word.id) ?? new Map());
        if (!plan) {
          result.unchanged++;
          if (file.native) settled.add(word.id);
          continue;
        }
        const { previous } = item;
        if (previous && !same(before.get(word.id)?.get(previous.language) ?? [], previous.meanings)) {
          skip(item.baseForm, "changed");
          continue;
        }

        const { reading, removed, meanings } = plan;
        if (reading || removed !== null) {
          await tx.update(lemmas).set({ ...(reading && { reading: reading.after }), ...(removed !== null && { removed }) }).where(eq(lemmas.id, word.id)).run();
        }
        for (const [language, { after }] of meanings) {
          await tx.delete(lemmaMeanings).where(and(eq(lemmaMeanings.lemmaId, word.id), eq(lemmaMeanings.language, language))).run();
          if (after.length) await tx.insert(lemmaMeanings).values(after.map((meaning, position) => ({ lemmaId: word.id, language, meaning, position }))).run();
        }
        reported.push(word.id);
        settled.add(word.id);

        if (removed === true) result.removed++;
        else if (removed === false) result.restored++;
        if (reading || meanings.size) result.changed++;
        show(
          {
            baseForm: item.baseForm,
            action: removed === null ? "change" : removed ? "remove" : "restore",
            reading,
            meanings: meanings.size ? { before: [...meanings.values()].flatMap((m) => m.before), after: [...meanings.values()].flatMap((m) => m.after) } : null,
          },
          item.note,
        );
      }
      // Wie beim Bearbeiten von Hand sind Meldungen damit erledigt
      for (let i = 0; i < reported.length; i += 500) await dismissReports(tx, reported.slice(i, i + 500));
      if (settle) {
        for (const key of file.checked ?? []) {
          const word = words.get(keyOf(key));
          if (word) settled.add(word.id);
        }
        result.answered = await settleWords(tx, settled, file.native ?? settle);
      }
      if (!apply) throw new Preview();
    });
  } catch (error) {
    if (!(error instanceof Preview)) throw error;
  }
  return result;
}

async function loadMeanings(db: Db): Promise<Map<number, Meanings>> {
  const result = new Map<number, Meanings>();
  for (const { lemmaId, language, meaning } of await db.select().from(lemmaMeanings).orderBy(asc(lemmaMeanings.position), asc(lemmaMeanings.id)).all()) {
    const own = result.get(lemmaId) ?? new Map<string, string[]>();
    own.set(language, [...(own.get(language) ?? []), meaning]);
    result.set(lemmaId, own);
  }
  return result;
}

const findWord = (db: Db, { language, baseForm, pos }: WordKey) =>
  db.select().from(lemmas).where(and(eq(lemmas.language, language), eq(lemmas.baseForm, baseForm), eq(lemmas.pos, pos))).get();

/** Was sich an dem Wort ändert, null = nichts */
function planChange(item: WordChange, word: Word, stored: Meanings) {
  const wanted = item.reading === undefined ? word.reading : item.reading?.trim() || null;
  const reading = wanted === word.reading ? null : { before: word.reading, after: wanted };
  const removed = item.removed === undefined || item.removed === word.removed ? null : item.removed;
  const meanings = new Map<string, { before: string[]; after: string[] }>();
  for (const [language, texts] of Object.entries(item.meanings ?? {})) {
    const before = stored.get(language) ?? [];
    const after = clean(texts);
    if (!same(before, after)) meanings.set(language, { before, after });
  }
  return reading || removed !== null || meanings.size ? { reading, removed, meanings } : null;
}

/** Hängt die Fundstellen um. Eine andere Datenbank hat andere IDs, deshalb zählen am Ende Satz und Stelle darin. */
async function reassign(tx: Db, tools: Awaited<ReturnType<ToolsFor>>, word: Word, item: WordReassignment) {
  const texts = [...new Set(item.places.map((place) => place.text))];
  const stored: { id: number; lemmaId: number; text: string; start: number; end: number }[] = [];
  for (let i = 0; i < texts.length; i += 500) {
    stored.push(
      ...(await tx
        .select({ id: occurrences.id, lemmaId: wordForms.lemmaId, text: subtitles.text, start: occurrences.positionStart, end: occurrences.positionEnd })
        .from(occurrences)
        .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
        .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
        .where(inArray(subtitles.text, texts.slice(i, i + 500)))
        .orderBy(asc(occurrences.id))
        .all()),
    );
  }
  const target = await findWord(tx, { ...item.target, language: item.language });

  // Dieselbe Zeile kann mehrmals vorkommen, jede Stelle zählt nur einmal. Die mit passender ID zuerst.
  const used = new Set<number>();
  const take = (lemmaId: number | undefined, text: string, start: number, end: number, id?: number) => {
    const matching = stored.filter((row) => !used.has(row.id) && row.lemmaId === lemmaId && row.text === text && row.start === start && row.end === end);
    const found = id === undefined ? matching[0] : matching.find((row) => row.id === id);
    if (found) used.add(found.id);
    return found;
  };
  const exact = item.places.map((place) => take(word.id, place.text, place.positionStart, place.positionEnd, place.occurrenceId));
  const bySurface = new Map<string, number[]>();
  let done = 0;
  let missing = 0;
  for (const [index, { text, positionStart, positionEnd }] of item.places.entries()) {
    const start = positionStart - item.before;
    const end = positionEnd + item.after;
    const found = exact[index] ?? take(word.id, text, positionStart, positionEnd);
    if (found && start >= 0 && end <= text.length && start < end) {
      const surface = text.slice(start, end);
      bySurface.set(surface, [...(bySurface.get(surface) ?? []), found.id]);
    } else if (!found && target && take(target.id, text, start, end)) done++;
    else missing++;
  }
  if (!bySurface.size) return { moved: 0, done, missing };

  // correctWord schreibt Lesung und Bedeutungen immer. Was die Datei nicht nennt, bleibt, wie es ist.
  const known = target ? await tx.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, target.id)).orderBy(asc(lemmaMeanings.position)).all() : [];
  const entry = known.length ? null : await tools.dictionary?.lookup(item.target.baseForm, item.target.pos);
  const meanings = clean(item.target.meanings ?? []);
  const input = {
    ...item.target,
    before: item.before,
    after: item.after,
    skip: [],
    remember: item.remember ?? false,
    reading: item.target.reading === undefined ? (target?.reading ?? entry?.reading ?? null) : item.target.reading,
    meanings: meanings.length
      ? meanings
      : pickMeanings(known.length ? known : (entry?.meanings ?? []).map(({ language, text }) => ({ language, meaning: text })), item.native),
  };
  let moved = 0;
  for (const ids of bySurface.values()) {
    try {
      const { moved: count } = (await correctWord(tx, tools, word.id, { ...input, occurrenceId: ids[0], only: ids }, item.native))!;
      moved += count;
      missing += ids.length - count;
    } catch (error) {
      // Kommt nur vor dem ersten Schreiben: Die Stelle hat eine vorige Korrektur im selben Satz schon überdeckt
      if (!(error instanceof CorrectionError)) throw error;
      missing += ids.length;
    }
  }
  return { moved, done, missing };
}
