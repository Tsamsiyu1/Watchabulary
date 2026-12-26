import { getTableColumns, getTableName, sql } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";

import type { Db } from "./index.js";
import * as schema from "./schema.js";

/** Reihenfolge nach Fremdschlüsseln. Es fehlen nur jlpt_words und cefr_words, diese Listen lädt jede Datenbank selbst. */
export const copiedTables: SQLiteTable[] = [
  schema.users,
  schema.serverSettings,
  schema.sessions,
  schema.accounts,
  schema.verifications,
  schema.libraries,
  schema.media,
  schema.mediaCovers,
  schema.userLibraries,
  schema.userTitles,
  schema.mediaUnits,
  schema.subtitles,
  schema.lineTranslations,
  schema.lemmas,
  schema.lemmaMeanings,
  schema.wordForms,
  schema.occurrences,
  schema.wordCorrections,
  schema.wordReports,
  schema.kanji,
  schema.lemmaKanji,
  schema.learningProgress,
  schema.reviewLogs,
  schema.studies,
  schema.pushDevices,
  schema.apiTokens,
  schema.vocabularyLists,
  schema.vocabularyListWords,
];

const BATCH = 1000;

/**
 * Kopiert alles aus einer Datenbank in eine leere andere, mit denselben IDs.
 * Die Quelle bleibt unverändert. Geht etwas schief, bleibt das Ziel leer.
 */
export async function copyDatabase(from: Db, to: Db, onTable: (table: string, rows: number) => void = () => {}) {
  await to.transaction(async (tx) => {
    for (const table of copiedTables) {
      // Die mitgelieferten Bibliotheken legt schon die Migration an
      if (table === schema.libraries) continue;
      if (await tx.select().from(table).limit(1).get()) {
        throw new Error(`The target database is not empty (table ${getTableName(table)})`);
      }
    }
    await tx.delete(schema.libraries).run();
    // Eine Transaktion auch beim Lesen, damit alles vom selben Stand ist
    await from.transaction(async (source) => {
      for (const table of copiedTables) {
        const rows = await source.select().from(table).all();
        for (let i = 0; i < rows.length; i += BATCH) await tx.insert(table).values(rows.slice(i, i + BATCH)).run();
        if (to.kind === "postgres" && "id" in getTableColumns(table) && rows.length > 0) {
          // Neue Zeilen sollen hinter den kopierten IDs weiterzählen
          const name = getTableName(table);
          await tx.rows(sql`SELECT setval(pg_get_serial_sequence(${name}, 'id'), (SELECT max(id) FROM ${table}))`);
        }
        onTable(getTableName(table), rows.length);
      }
    });
  });
}
