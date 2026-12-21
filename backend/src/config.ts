import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Alle lokalen Daten (SQLite-Datenbank, JMdict) liegen in DATA_DIR.
 * Standard ist der Ordner `data/` im Repository.
 */
export const dataDir = resolve(process.env.DATA_DIR ?? resolve(repoRoot, "data"));

export const config = {
  dataDir,
  databasePath: resolve(process.env.DATABASE_PATH ?? resolve(dataDir, "watchabulary.db")),
  jmdict: {
    dbPath: resolve(process.env.JMDICT_DB_PATH ?? resolve(dataDir, "jmdict/db")),
    jsonPath: resolve(
      process.env.JMDICT_JSON_PATH ?? resolve(dataDir, "jmdict/jmdict-all-3.6.2.json"),
    ),
  },
  /** Sprachen der Bedeutungen, die beim Import gespeichert werden (JMdict-Codes). */
  meaningLanguages: (process.env.MEANING_LANGUAGES ?? "ger,eng").split(",").map((l) => l.trim()),
  migrationsFolder: resolve(repoRoot, "backend/drizzle"),
};
