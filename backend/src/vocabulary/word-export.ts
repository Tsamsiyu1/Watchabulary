import { sql } from "drizzle-orm";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import type { Db } from "../db/index.js";
import { WORDS_FORMAT, WORDS_VERSION } from "./word-file.js";

/** Was im Export steht. Adressen und IDs von Jellyfin und TMDB gehören nicht hinein, Konten und Lernstand auch nicht. */
const TABLES = {
  lemmas: "id, language, base_form, pos, reading, dictionary_form, jmdict_id, removed",
  lemma_meanings: "id, lemma_id, language, meaning, position",
  word_forms: "id, lemma_id, surface, grammar",
  occurrences: "id, form_id, subtitle_id, position_start, position_end",
  subtitles: "id, media_unit_id, number, start_time, end_time, text",
  line_translations: "subtitle_id, surface, language, translation",
  media_units: "id, media_id, season, number, title, type",
  media: "id, title, type, language, author",
};

/** Alle Wörter des Servers mit Bedeutungen, Fundstellen und Sätzen, gepackt. Einlesen: word-import.ts */
export async function exportWords(db: Db): Promise<Buffer> {
  // In einer Transaktion, damit alles vom selben Stand ist
  const tables = await db.transaction(async (tx) => {
    const result: Record<string, unknown[]> = {};
    for (const [table, columns] of Object.entries(TABLES)) {
      result[table] = await tx.rows(sql.raw(`SELECT ${columns} FROM ${table} ORDER BY ${table === "line_translations" ? "subtitle_id, surface, language" : "id"}`));
    }
    return result;
  });
  return await promisify(gzip)(JSON.stringify({ format: WORDS_FORMAT, version: WORDS_VERSION, createdAt: new Date().toISOString(), ...tables }));
}
