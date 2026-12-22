import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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

/**
 * Geheimnis für Better Auth. Ohne BETTER_AUTH_SECRET wird beim ersten
 * Start eins erzeugt und in DATA_DIR/auth-secret gespeichert.
 */
function loadAuthSecret(): string {
  const fromEnv = process.env.BETTER_AUTH_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const file = resolve(dataDir, "auth-secret");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);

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
  meaningLanguages: (process.env.MEANING_LANGUAGES ?? "eng,ger").split(",").map((l) => l.trim()),
  migrationsFolder: resolve(repoRoot, "backend/drizzle"),
  /**
   * Einstellungen, die sonst der Admin in der App setzt (server/settings.ts).
   * Eine gesetzte Umgebungsvariable hat Vorrang.
   */
  settingsFromEnv: {
    jellyfinUrl: process.env.JELLYFIN_URL?.trim() || undefined,
    tmdbApiKey: process.env.TMDB_API_KEY?.trim() || undefined,
    tmdbLanguage: process.env.TMDB_LANGUAGE?.trim() || undefined,
    jimakuApiKey: process.env.JIMAKU_API_KEY?.trim() || undefined,
    openSubtitlesApiKey: process.env.OPENSUBTITLES_API_KEY?.trim() || undefined,
    openSubtitlesUsername: process.env.OPENSUBTITLES_USERNAME?.trim() || undefined,
    openSubtitlesPassword: process.env.OPENSUBTITLES_PASSWORD || undefined,
    allowRegistration: process.env.ALLOW_REGISTRATION?.trim() ? process.env.ALLOW_REGISTRATION.trim() !== "false" : undefined,
  },
  /** Öffentliche Adresse der App (BASE_URL), leer: wird aus der Anfrage abgeleitet */
  baseUrl: process.env.BASE_URL?.trim() || undefined,
  /** Weitere erlaubte Herkunftsadressen für Anmeldeanfragen, kommagetrennt */
  trustedOrigins: list(process.env.TRUSTED_ORIGINS),
  get authSecret() {
    return loadAuthSecret();
  },
  /** Session-Cookie nur über HTTPS senden (hinter einem Reverse-Proxy mit TLS auf true setzen) */
  secureCookies: process.env.SECURE_COOKIES === "true",
  /** Gebautes Frontend, das der Server unter / ausliefert */
  staticDir: resolve(process.env.STATIC_DIR ?? resolve(repoRoot, "frontend/dist")),
};
