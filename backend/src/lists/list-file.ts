import { z } from "zod";

import type { Db } from "../db/index.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { createList, getListWords, getOwnList, ListError, MAX_WORDS_PER_LIST, prepareWords, type AddResult } from "./lists.js";

/**
 * Datei, mit der eine Vokabelliste weitergegeben wird. Untertitelsätze und Videos stehen bewusst nicht darin, die
 * sind meist geschützt. Beim Empfänger findet die App Sätze und Szenen über das Wort in dessen eigenen Folgen.
 */
const FORMAT = "watchabulary-list";
const VERSION = 1;
const ATTRIBUTION = "Dictionary meanings and readings: JMdict/EDICT and JMnedict, © EDRDG, CC BY-SA 4.0, https://www.edrdg.org/edrdg/licence.html";

const text = (max: number) => z.string().trim().max(max);
const number = z.number().int().min(0).max(100_000).nullable().default(null);

export const detailsSchema = z.object({
  name: text(100).min(1),
  description: text(2000).default(""),
  author: text(100).default(""),
});

const readingSchema = text(100).nullable().default(null);
const meaningsSchema = z.array(text(500)).max(100).default([]);
const noteSchema = text(2000).default("");
export const wordDetailsSchema = z.object({ reading: readingSchema, meanings: meaningsSchema, note: noteSchema });

const fileSchema = detailsSchema.extend({
  format: z.literal(FORMAT),
  version: z.number(),
  words: z
    .array(
      z.object({
        word: text(100).min(1),
        pos: text(20).optional(),
        reading: readingSchema,
        meanings: meaningsSchema,
        note: noteSchema,
        source: z.object({ title: text(300).min(1), season: number, episode: number }).nullable().default(null),
      }),
    )
    .max(MAX_WORDS_PER_LIST),
});

export type ListFile = Omit<z.infer<typeof fileSchema>, "format"> & { format: string; attribution: string };

export async function exportList(db: Db, userId: number, id: number): Promise<ListFile> {
  const { name, description, author } = await getOwnList(db, userId, id);
  const words = await getListWords(db, userId, "lemma", id);
  return {
    format: FORMAT,
    version: VERSION,
    name,
    description,
    author,
    attribution: ATTRIBUTION,
    words: words.map(({ baseForm, pos, reading, meanings, note, source }) => ({ word: baseForm, pos, reading, meanings, note, source })),
  };
}

/** Prüft eine Datei und sagt möglichst genau, was daran nicht stimmt. */
export function parseListFile(content: unknown): z.infer<typeof fileSchema> {
  const head = z.object({ format: z.literal(FORMAT), version: z.number() }).safeParse(content);
  if (!head.success) throw new ListError("This file is not a Watchabulary list");
  if (head.data.version > VERSION) throw new ListError("This list was made with a newer version of Watchabulary. Update the server to import it.");
  const parsed = fileSchema.safeParse(content);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const [field, index] = issue.path;
  const place = field === "words" && typeof index === "number" ? `word ${index + 1}` : String(field ?? "file");
  throw new ListError(`This list cannot be imported (${place}: ${issue.message})`);
}

/** Legt aus der Datei eine neue Liste an, ganz oder gar nicht. */
export async function importList(
  db: Db,
  deps: { tokenizer: Tokenizer; dictionary: Dictionary | null },
  userId: number,
  content: unknown,
): Promise<AddResult & { id: number }> {
  const { words, name, description, author } = parseListFile(content);
  const write = await prepareWords(db, deps, words);
  return await db.transaction(async (tx) => {
    const id = await createList(tx, userId, { name, description, author });
    return { id, ...(await write(tx, id)) };
  });
}
