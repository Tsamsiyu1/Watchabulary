import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Alle lokalen Daten (SQLite-Datenbank, Wörterbücher) liegen in DATA_DIR.
 * Standard ist der Ordner `data/` im Repository.
 */
export const dataDir = resolve(process.env.DATA_DIR ?? resolve(repoRoot, "data"));

const dictionaryDir = resolve(dataDir, "jmdict");

/**
 * Sucht die neueste passende JSON-Datei in data/jmdict, damit nach einem
 * Update (z. B. jmdict-all-3.6.3.json) nichts umkonfiguriert werden muss.
 */
function findDictionaryFile(pattern: RegExp): string | undefined {
  if (!existsSync(dictionaryDir)) return undefined;
  const match = readdirSync(dictionaryDir)
    .filter((name) => pattern.test(name))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  return match ? resolve(dictionaryDir, match) : undefined;
}

export const config = {
  dataDir,
  databasePath: resolve(process.env.DATABASE_PATH ?? resolve(dataDir, "watchabulary.db")),
  jmdict: {
    dbPath: resolve(process.env.JMDICT_DB_PATH ?? resolve(dictionaryDir, "db")),
    jsonPath: resolve(
      process.env.JMDICT_JSON_PATH ??
        findDictionaryFile(/^jmdict-all-.*\.json$/) ??
        findDictionaryFile(/^jmdict-.*\.json$/) ??
        resolve(dictionaryDir, "jmdict-all.json"),
    ),
  },
  /** Namenswörterbuch (optional): Figuren-, Orts- und Firmennamen */
  jmnedict: {
    dbPath: resolve(process.env.JMNEDICT_DB_PATH ?? resolve(dictionaryDir, "jmnedict-db")),
    jsonPath: resolve(
      process.env.JMNEDICT_JSON_PATH ??
        findDictionaryFile(/^jmnedict-.*\.json$/) ??
        resolve(dictionaryDir, "jmnedict-all.json"),
    ),
  },
  /** Sprachen der Bedeutungen, die beim Import gespeichert werden (JMdict-Codes). */
  meaningLanguages: (process.env.MEANING_LANGUAGES ?? "ger,eng").split(",").map((l) => l.trim()),
  migrationsFolder: resolve(repoRoot, "backend/drizzle"),
  /** Optionaler Jellyfin-Server für Anmeldung und Bibliothek */
  jellyfinUrl: process.env.JELLYFIN_URL?.trim() || null,
  /** Dürfen sich neue Nutzer selbst registrieren? */
  allowRegistration: process.env.ALLOW_REGISTRATION !== "false",
  /** Session-Cookie nur über HTTPS senden (hinter einem Reverse-Proxy mit TLS auf true setzen) */
  secureCookies: process.env.SECURE_COOKIES === "true",
  /** Gebautes Frontend, das der Server unter / ausliefert */
  staticDir: resolve(process.env.STATIC_DIR ?? resolve(repoRoot, "frontend/dist")),
};
