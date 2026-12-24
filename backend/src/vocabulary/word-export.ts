import { sql, type SQL } from "drizzle-orm";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import type { Db } from "../db/index.js";
import { inScope, type ExportScope } from "./export-scope.js";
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

/** Was davon zu einem Titel oder einer Folge gehört, je Tabelle */
function conditionsFor(scope: ExportScope): Record<keyof typeof TABLES, SQL> {
  const units = sql`SELECT id FROM media_units WHERE ${inScope(scope)}`;
  const lines = sql`SELECT id FROM subtitles WHERE media_unit_id IN (${units})`;
  const forms = sql`SELECT form_id FROM occurrences WHERE subtitle_id IN (${lines})`;
  const words = sql`SELECT lemma_id FROM word_forms WHERE id IN (${forms})`;
  return {
    lemmas: sql`id IN (${words})`,
    lemma_meanings: sql`lemma_id IN (${words})`,
    word_forms: sql`id IN (${forms})`,
    occurrences: sql`subtitle_id IN (${lines})`,
    subtitles: sql`media_unit_id IN (${units})`,
    line_translations: sql`subtitle_id IN (${lines})`,
    media_units: sql`id IN (${units})`,
    media: sql`id IN (SELECT media_id FROM media_units WHERE ${inScope(scope)})`,
  };
}

/** Alle Wörter des Servers oder nur die aus `scope`, mit Bedeutungen, Fundstellen und Sätzen, gepackt. Einlesen: word-import.ts */
export async function exportWords(db: Db, scope?: ExportScope): Promise<Buffer> {
  const conditions = scope && conditionsFor(scope);
  // In einer Transaktion, damit alles vom selben Stand ist
  const tables = await db.transaction(async (tx) => {
    const result: Record<string, unknown[]> = {};
    for (const [table, columns] of Object.entries(TABLES)) {
      result[table] = await tx.rows(
        sql`${sql.raw(`SELECT ${columns} FROM ${table}`)} WHERE ${conditions?.[table as keyof typeof TABLES] ?? sql`true`} ORDER BY ${sql.raw(table === "line_translations" ? "subtitle_id, surface, language" : "id")}`,
      );
    }
    return result;
  });
  return await promisify(gzip)(JSON.stringify({ format: WORDS_FORMAT, version: WORDS_VERSION, createdAt: new Date().toISOString(), ...tables }));
}
