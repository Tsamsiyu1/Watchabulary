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

/** Ein Tippfehler soll auffallen und nicht still eine leere SQLite-Datenbank anlegen. */
function loadDatabaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return undefined;
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must start with postgres://");
  return url;
}

/** Nur Protokoll und Host, ein Schrägstrich am Ende würde die Callback-Adresse verfälschen. */
const originOf = (value: string | undefined) => {
  const url = value?.trim();
  return url && URL.canParse(url) ? new URL(url).origin : undefined;
};

const flag = (value: string | undefined) => (value?.trim() ? value.trim() !== "false" : undefined);

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);

export const config = {
  dataDir,
  /** Postgres statt SQLite, z. B. postgres://nutzer:passwort@host:5432/watchabulary */
  databaseUrl: loadDatabaseUrl(),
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
  /** Kanji mit Lesungen und Bedeutungen aus KANJIDIC2 */
  kanjidic: {
    dataPath: resolve(dictionaryDir, "kanjidic.json"),
    jsonPath: findDictionaryFile(/^kanjidic2-all-.*\.json$/) ?? resolve(dictionaryDir, "kanjidic2-all.json"),
  },
  /** Englisch-deutsches Wörterbuch von WikDict */
  wikdictPath: resolve(process.env.WIKDICT_PATH ?? resolve(dataDir, "wikdict/en-de.sqlite3")),
  /** Sprachen der Bedeutungen, die beim Import gespeichert werden (JMdict-Codes). */
  meaningLanguages: (process.env.MEANING_LANGUAGES ?? "eng,ger").split(",").map((l) => l.trim()),
  migrations: {
    sqlite: resolve(repoRoot, "backend/drizzle"),
    postgres: resolve(repoRoot, "backend/drizzle-postgres"),
  },
  /**
   * Einstellungen, die sonst der Admin in der App setzt (server/settings.ts).
   * Eine gesetzte Umgebungsvariable hat Vorrang.
   */
  settingsFromEnv: {
    jellyfinUrl: process.env.JELLYFIN_URL?.trim() || undefined,
    jellyfinApiKey: process.env.JELLYFIN_API_KEY?.trim() || undefined,
    tmdbApiKey: process.env.TMDB_API_KEY?.trim() || undefined,
    tmdbLanguage: process.env.TMDB_LANGUAGE?.trim() || undefined,
    jimakuApiKey: process.env.JIMAKU_API_KEY?.trim() || undefined,
    openSubtitlesApiKey: process.env.OPENSUBTITLES_API_KEY?.trim() || undefined,
    openSubtitlesUsername: process.env.OPENSUBTITLES_USERNAME?.trim() || undefined,
    openSubtitlesPassword: process.env.OPENSUBTITLES_PASSWORD || undefined,
    deeplApiKey: process.env.DEEPL_API_KEY?.trim() || undefined,
    bookorbitUrl: process.env.BOOKORBIT_URL?.trim() || undefined,
    bookorbitApiKey: process.env.BOOKORBIT_API_KEY?.trim() || undefined,
    allowRegistration: flag(process.env.ALLOW_REGISTRATION),
    oidcIssuer: process.env.OIDC_ISSUER?.trim() || undefined,
    oidcClientId: process.env.OIDC_CLIENT_ID?.trim() || undefined,
    oidcClientSecret: process.env.OIDC_CLIENT_SECRET?.trim() || undefined,
    oidcName: process.env.OIDC_NAME?.trim() || undefined,
    oidcAllowSignUp: flag(process.env.OIDC_ALLOW_SIGN_UP),
    publicUrl: originOf(process.env.BASE_URL),
  },
  /** Öffentliche Adresse der App (BASE_URL), leer: wird aus der Anfrage abgeleitet */
  baseUrl: process.env.BASE_URL?.trim() || undefined,
  /** Weitere erlaubte Herkunftsadressen für Anmeldeanfragen, kommagetrennt */
  trustedOrigins: list(process.env.TRUSTED_ORIGINS),
  get authSecret() {
    return loadAuthSecret();
  },
  /** PASSWORD_LOGIN=false: Anmeldung nur noch über OIDC, sobald ein Anbieter eingerichtet ist */
  passwordLogin: flag(process.env.PASSWORD_LOGIN) ?? true,
  /** Session-Cookie nur über HTTPS senden (hinter einem Reverse-Proxy mit TLS auf true setzen) */
  secureCookies: process.env.SECURE_COOKIES === "true",
  /** Gebautes Frontend, das der Server unter / ausliefert */
  staticDir: resolve(process.env.STATIC_DIR ?? resolve(repoRoot, "frontend/dist")),
};
