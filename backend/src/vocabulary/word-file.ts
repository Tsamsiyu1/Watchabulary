import { z } from "zod";

import { learningLanguages, MEANING_LANGUAGES, nativeLanguages, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { parseJsonFile } from "../lib/json-file.js";
import { correctablePos } from "./corrections.js";

/**
 * Dateien für den Import von Wörtern: ein Export dieses oder eines anderen Servers (word-export.ts) oder eine
 * Korrekturdatei, die nur die Änderungen enthält. Wörter werden über Sprache, Grundform und Wortart gefunden.
 */
export const WORDS_FORMAT = "watchabulary-words";
export const WORDS_VERSION = 1;
export const CORRECTIONS_FORMAT = "watchabulary-corrections";
export const CORRECTIONS_VERSION = 1;

export const MAX_WORD_FILE_BYTES = 50 * 1024 * 1024;

/** Die Datei lässt sich nicht einlesen. */
export class WordFileError extends Error {}

export interface WordKey {
  language: LearningLanguage;
  baseForm: string;
  pos: string;
}

/** Neuer Stand eines Worts. Was fehlt, bleibt, wie es ist. */
export interface WordChange extends WordKey {
  reading?: string | null;
  /** Je Sprache (JMdict-Code wie "ger"), eine leere Liste löscht die Bedeutungen in dieser Sprache */
  meanings?: Record<string, string[]>;
  removed?: boolean;
  /** Bedeutungen, von denen die Korrektur ausgeht. Stehen dort inzwischen andere, wird sie übersprungen. */
  previous?: { language: string; meanings: string[] };
  note?: string;
}

/** Fundstellen, die in Wahrheit ein anderes Wort sind, siehe correctWord */
export interface WordReassignment extends WordKey {
  target: { baseForm: string; pos: string; reading?: string | null; meanings?: string[] };
  before: number;
  after: number;
  places: { occurrenceId?: number; text: string; positionStart: number; positionEnd: number }[];
  native: NativeLanguage;
  /** Auch bei späteren Importen anwenden, siehe correctWord */
  remember?: boolean;
  note?: string;
}

export interface WordFile {
  reassignments: WordReassignment[];
  changes: WordChange[];
  /** Nur bei Korrekturen: geprüfte Wörter, die schon stimmen. Damit warten sie nicht länger auf eine KI. */
  checked?: WordKey[];
  /** Nur bei Korrekturen: für wen die Bedeutungen sind */
  native?: NativeLanguage;
}

const id = z.int().positive();
const reading = z.string().max(100).nullable();
const meanings = z.array(z.string().max(500)).max(100);
const offset = z.int().min(-100).max(100);
const position = z.int().min(0);

const lemma = z.object({ baseForm: z.string().min(1).max(500), pos: z.string().min(1).max(50) });
const entry = {
  lemma,
  note: z.string().max(500).optional(),
};
const previous = z.array(z.string()).optional();
const correction = z.discriminatedUnion("action", [
  z.object({ ...entry, action: z.literal("meanings"), reading: reading.optional(), meanings: meanings.refine((list) => list.some((text) => text.trim())), previous }),
  z.object({ ...entry, action: z.literal("remove"), previous }),
  z.object({
    ...entry,
    action: z.literal("reassign"),
    target: z.object({ baseForm: z.string().trim().min(1).max(100), pos: z.enum(correctablePos), reading: reading.optional(), meanings: meanings.optional() }),
    before: offset,
    after: offset,
    places: z.array(z.object({ occurrenceId: id.optional(), text: z.string(), positionStart: position, positionEnd: position })).min(1),
  }),
]);
const correctionsSchema = z.object({
  language: z.enum(learningLanguages),
  /** Sprache der Bedeutungen */
  native: z.enum(nativeLanguages),
  corrections: z.array(correction),
  checked: z.array(lemma).optional(),
});

const wordsSchema = z.object({
  lemmas: z.array(
    z.object({
      id,
      language: z.enum(learningLanguages),
      base_form: z.string().min(1),
      pos: z.string().min(1),
      reading: z.string().nullable(),
      removed: z.union([z.boolean(), z.literal(0), z.literal(1)]),
    }),
  ),
  lemma_meanings: z.array(z.object({ lemma_id: id, language: z.string().min(1).max(20), meaning: z.string().min(1), position: z.int() })),
});

function fromCorrections({ language, native, corrections, checked }: z.infer<typeof correctionsSchema>): WordFile {
  const meaningLanguage = MEANING_LANGUAGES[translationLanguage(native, language)];
  const file: WordFile = { reassignments: [], changes: [], checked: checked?.map((key) => ({ language, ...key })), native };
  for (const item of corrections) {
    const common = { language, ...item.lemma, note: item.note };
    if (item.action === "reassign") {
      const { target, before, after, places } = item;
      file.reassignments.push({ ...common, target, before, after, places, native });
      continue;
    }
    const base = { ...common, previous: item.previous && { language: meaningLanguage, meanings: item.previous } };
    file.changes.push(item.action === "remove" ? { ...base, removed: true } : { ...base, reading: item.reading, meanings: { [meaningLanguage]: item.meanings } });
  }
  return file;
}

function fromExport({ lemmas, lemma_meanings }: z.infer<typeof wordsSchema>): WordFile {
  const byLemma = new Map<number, Record<string, string[]>>();
  for (const { lemma_id, language, meaning } of [...lemma_meanings].sort((a, b) => a.position - b.position)) {
    const known = byLemma.get(lemma_id) ?? {};
    (known[language] ??= []).push(meaning);
    byLemma.set(lemma_id, known);
  }
  // Fehlt einem Wort eine Sprache, die der Export sonst enthält, hatte es dort keine Bedeutung
  const known = new Map<LearningLanguage, Set<string>>();
  for (const { id, language } of lemmas) {
    known.set(language, new Set([...(known.get(language) ?? []), ...Object.keys(byLemma.get(id) ?? {})]));
  }
  return {
    reassignments: [],
    changes: lemmas.map(({ id, language, base_form, pos, reading, removed }) => {
      const own = byLemma.get(id);
      return {
        language,
        baseForm: base_form,
        pos,
        reading,
        removed: Boolean(removed),
        // Ohne jede Bedeutung war vielleicht nur kein Wörterbuch installiert
        meanings: own && { ...Object.fromEntries([...known.get(language)!].map((code) => [code, []])), ...own },
      };
    }),
  };
}

export async function readWordFile(file: Buffer): Promise<WordFile> {
  const { content, data } = await parseJsonFile(file).catch(() => {
    throw new WordFileError("This file contains no words from Watchabulary");
  });
  const { format, version, lemmas } = (data ?? {}) as Record<string, unknown>;
  const isCorrections = format === CORRECTIONS_FORMAT;
  // Exporte über die Konsole von Version 0.20 haben noch keine Kennung
  if (!isCorrections && format !== WORDS_FORMAT && !(format === undefined && Array.isArray(lemmas))) {
    throw new WordFileError("This file contains no words from Watchabulary");
  }
  if (typeof version === "number" && version > (isCorrections ? CORRECTIONS_VERSION : WORDS_VERSION)) {
    throw new WordFileError("This file was made for a newer version of Watchabulary. Update the server first.");
  }
  const parsed = isCorrections ? correctionsSchema.transform(fromCorrections).safeParse(data) : wordsSchema.transform(fromExport).safeParse(data);
  // Nullzeichen kann Postgres nicht speichern
  if (content.includes("\\u0000")) throw new WordFileError("This file is damaged and cannot be imported");
  if (!parsed.success) {
    // Die erste falsche Stelle hilft beim Berichtigen von Hand
    const path = parsed.error.issues[0].path.join(".");
    throw new WordFileError(path ? `This file is damaged and cannot be imported (${path})` : "This file is damaged and cannot be imported");
  }
  return parsed.data;
}
