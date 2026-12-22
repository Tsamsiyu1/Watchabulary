import { inArray } from "drizzle-orm";
import { z } from "zod";

import { createTmdbClient, TmdbError, type TmdbClient } from "../artwork/tmdb.js";
import type { Db } from "../db/index.js";
import { serverSettings } from "../db/schema.js";
import { createJellyfinClient, type JellyfinClient } from "../jellyfin/client.js";

export interface ServerSettingsValues {
  /** Dürfen sich neue Nutzer selbst registrieren? */
  allowRegistration: boolean;
  jellyfinUrl: string | null;
  tmdbApiKey: string | null;
  /** Sprache der TMDB-Abfragen (beeinflusst, welches Poster gewählt wird) */
  tmdbLanguage: string;
}

const KEYS = ["allowRegistration", "jellyfinUrl", "tmdbApiKey", "tmdbLanguage"] as const;
const DEFAULTS: ServerSettingsValues = {
  allowRegistration: true,
  jellyfinUrl: null,
  tmdbApiKey: null,
  tmdbLanguage: "en-US",
};

const emptyToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);

const patchSchema = z.strictObject({
  allowRegistration: z.boolean().optional(),
  jellyfinUrl: z
    .preprocess(emptyToNull, z.url({ protocol: /^https?$/, error: "Jellyfin URL must start with http:// or https://" }).nullable())
    .optional(),
  tmdbApiKey: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  tmdbLanguage: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, "TMDB language must look like en-US")
    .optional(),
});

/** Eingabefehler, die der Admin sehen soll. */
export class SettingsError extends Error {}

export type ServerSettings = ReturnType<typeof createServerSettings>;

/**
 * Einstellungen, die ein Admin zur Laufzeit ändern kann. Umgebungsvariablen
 * haben Vorrang und sperren die jeweilige Einstellung. Die Clients für
 * Jellyfin und TMDB werden nach einer Änderung neu erstellt, deshalb immer
 * über dieses Objekt zugreifen statt sie zu merken.
 */
export function createServerSettings(
  db: Db,
  options: { env?: Partial<ServerSettingsValues>; fetch?: typeof fetch } = {},
) {
  const env = Object.fromEntries(
    Object.entries(options.env ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<ServerSettingsValues>;
  const doFetch = options.fetch ?? fetch;

  let values: ServerSettingsValues;
  let jellyfin: JellyfinClient | null;
  let tmdb: TmdbClient | null;

  const tmdbClient = (key: string, language: string) => createTmdbClient(key, { language, fetch: doFetch });

  function load() {
    const rows = db.select().from(serverSettings).where(inArray(serverSettings.key, [...KEYS])).all();
    values = { ...DEFAULTS, ...Object.fromEntries(rows.map((row) => [row.key, row.value])), ...env };
    jellyfin = values.jellyfinUrl ? createJellyfinClient(values.jellyfinUrl, { fetch: doFetch }) : null;
    tmdb = values.tmdbApiKey ? tmdbClient(values.tmdbApiKey, values.tmdbLanguage) : null;
  }
  load();

  async function checkJellyfin(url: string) {
    let info: { Id?: string } | null = null;
    try {
      const response = await doFetch(`${url}/System/Info/Public`, { signal: AbortSignal.timeout(8_000) });
      if (response.ok) info = (await response.json()) as { Id?: string };
    } catch {
      // nicht erreichbar oder keine JSON-Antwort
    }
    if (!info?.Id) throw new SettingsError(`No Jellyfin server found at ${url}`);
  }

  return {
    get values(): Readonly<ServerSettingsValues> {
      return values;
    },
    get jellyfin() {
      return jellyfin;
    },
    get tmdb() {
      return tmdb;
    },

    /** Für die Einstellungsseite. Der TMDB-Schlüssel verlässt den Server nicht. */
    describe() {
      const { tmdbApiKey, ...rest } = values;
      return { ...rest, tmdbConfigured: tmdbApiKey !== null, locked: KEYS.filter((key) => key in env) };
    },

    /** Prüft und speichert die übergebenen Einstellungen, alle oder keine. */
    async update(input: unknown) {
      const parsed = patchSchema.safeParse(input);
      if (!parsed.success) throw new SettingsError(parsed.error.issues[0]?.message ?? "Invalid settings");
      const patch = parsed.data;
      if (patch.jellyfinUrl) patch.jellyfinUrl = patch.jellyfinUrl.trim().replace(/\/+$/, "");

      const entries = KEYS.filter((key) => patch[key] !== undefined).map((key) => ({ key, value: patch[key] as unknown }));
      const locked = entries.find(({ key }) => key in env);
      if (locked) throw new SettingsError(`${locked.key} is set by an environment variable`);

      if (patch.jellyfinUrl && patch.jellyfinUrl !== values.jellyfinUrl) await checkJellyfin(patch.jellyfinUrl);
      if (patch.tmdbApiKey) {
        try {
          await tmdbClient(patch.tmdbApiKey, values.tmdbLanguage).search("tv", "Conan");
        } catch (error) {
          throw error instanceof TmdbError ? new SettingsError(error.message) : error;
        }
      }

      db.transaction((tx) => {
        for (const { key, value } of entries) {
          // null = zurück auf den Standard
          if (value === null) tx.delete(serverSettings).where(inArray(serverSettings.key, [key])).run();
          else
            tx.insert(serverSettings).values({ key, value }).onConflictDoUpdate({ target: serverSettings.key, set: { value } }).run();
        }
      });
      load();
    },
  };
}
