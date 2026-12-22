import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { createTmdbClient, TmdbError, type TmdbClient } from "../artwork/tmdb.js";
import type { Db } from "../db/index.js";
import { serverSettings } from "../db/schema.js";
import { createJellyfinClient, type JellyfinClient } from "../jellyfin/client.js";
import { createJimakuClient } from "../subtitle-providers/jimaku.js";
import { createOpenSubtitlesClient } from "../subtitle-providers/opensubtitles.js";
import { SubtitleProviderError, type SubtitleProvider } from "../subtitle-providers/provider.js";
import { createDeeplClient, DeeplError, type DeeplClient } from "../translation/deepl.js";

export interface ServerSettingsValues {
  /** Dürfen sich neue Nutzer selbst registrieren? */
  allowRegistration: boolean;
  jellyfinUrl: string | null;
  tmdbApiKey: string | null;
  /** Sprache der TMDB-Abfragen (beeinflusst, welches Poster gewählt wird) */
  tmdbLanguage: string;
  jimakuApiKey: string | null;
  openSubtitlesApiKey: string | null;
  /** Konto bei OpenSubtitles, optional für ein höheres Download-Limit */
  openSubtitlesUsername: string | null;
  openSubtitlesPassword: string | null;
  /** DeepL: übersetzt Sätze und Wörter auf den Lernkarten */
  deeplApiKey: string | null;
}

const KEYS = [
  "allowRegistration",
  "jellyfinUrl",
  "tmdbApiKey",
  "tmdbLanguage",
  "jimakuApiKey",
  "openSubtitlesApiKey",
  "openSubtitlesUsername",
  "openSubtitlesPassword",
  "deeplApiKey",
] as const;
const DEFAULTS: ServerSettingsValues = {
  allowRegistration: true,
  jellyfinUrl: null,
  tmdbApiKey: null,
  tmdbLanguage: "en-US",
  jimakuApiKey: null,
  openSubtitlesApiKey: null,
  openSubtitlesUsername: null,
  openSubtitlesPassword: null,
  deeplApiKey: null,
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
  jimakuApiKey: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  openSubtitlesApiKey: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  openSubtitlesUsername: z.preprocess(emptyToNull, z.string().trim().max(200).nullable()).optional(),
  openSubtitlesPassword: z.preprocess(emptyToNull, z.string().max(1000).nullable()).optional(),
  deeplApiKey: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
});

/** Eingabefehler, die der Admin sehen soll. */
export class SettingsError extends Error {}

export type ServerSettings = Awaited<ReturnType<typeof createServerSettings>>;

/**
 * Einstellungen, die ein Admin zur Laufzeit ändern kann. Umgebungsvariablen
 * haben Vorrang und sperren die jeweilige Einstellung. Die Clients für
 * Jellyfin und TMDB werden nach einer Änderung neu erstellt, deshalb immer
 * über dieses Objekt zugreifen statt sie zu merken.
 */
export async function createServerSettings(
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
  let subtitleProviders: SubtitleProvider[];
  let deepl: DeeplClient | null;

  const tmdbClient = (key: string, language: string) => createTmdbClient(key, { language, fetch: doFetch });

  const deeplClient = (apiKey: string) => createDeeplClient({ apiKey, fetch: doFetch });

  const openSubtitlesClient = (from: ServerSettingsValues) =>
    from.openSubtitlesApiKey
      ? createOpenSubtitlesClient({
          apiKey: from.openSubtitlesApiKey,
          username: from.openSubtitlesUsername,
          password: from.openSubtitlesPassword,
          fetch: doFetch,
        })
      : null;

  const jimakuClient = (from: ServerSettingsValues) =>
    from.jimakuApiKey ? createJimakuClient({ apiKey: from.jimakuApiKey, fetch: doFetch }) : null;

  async function verify(provider: SubtitleProvider | null) {
    try {
      await provider?.verify();
    } catch (error) {
      throw error instanceof SubtitleProviderError ? new SettingsError(error.message) : error;
    }
  }

  async function load() {
    const rows = await db.select().from(serverSettings).where(inArray(serverSettings.key, [...KEYS])).all();
    values = { ...DEFAULTS, ...Object.fromEntries(rows.map((row) => [row.key, row.value])), ...env };
    jellyfin = values.jellyfinUrl ? createJellyfinClient(values.jellyfinUrl, { fetch: doFetch }) : null;
    tmdb = values.tmdbApiKey ? tmdbClient(values.tmdbApiKey, values.tmdbLanguage) : null;
    subtitleProviders = [jimakuClient(values), openSubtitlesClient(values)].filter((provider) => provider !== null);
    deepl = values.deeplApiKey ? deeplClient(values.deeplApiKey) : null;
  }
  await load();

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
    get subtitleProviders() {
      return subtitleProviders;
    },
    get deepl() {
      return deepl;
    },

    /** Für die Einstellungsseite. Schlüssel und Passwort verlassen den Server nicht. */
    describe() {
      const { tmdbApiKey, jimakuApiKey, openSubtitlesApiKey, openSubtitlesPassword, deeplApiKey, ...rest } = values;
      return {
        ...rest,
        tmdbConfigured: tmdbApiKey !== null,
        jimakuConfigured: jimakuApiKey !== null,
        openSubtitlesConfigured: openSubtitlesApiKey !== null,
        openSubtitlesPasswordSet: openSubtitlesPassword !== null,
        deeplConfigured: deeplApiKey !== null,
        locked: KEYS.filter((key) => key in env),
      };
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

      if (patch.deeplApiKey) {
        try {
          await deeplClient(patch.deeplApiKey).usage();
        } catch (error) {
          throw error instanceof DeeplError ? new SettingsError(error.message) : error;
        }
      }

      if (patch.jimakuApiKey) await verify(jimakuClient({ ...values, jimakuApiKey: patch.jimakuApiKey }));
      if (entries.some(({ key, value }) => key.startsWith("openSubtitles") && value !== null)) {
        const next = { ...values, ...patch } as ServerSettingsValues;
        if (!next.openSubtitlesApiKey) throw new SettingsError("OpenSubtitles needs an API key");
        if (Boolean(next.openSubtitlesUsername) !== Boolean(next.openSubtitlesPassword)) {
          throw new SettingsError("Enter both the OpenSubtitles username and password, or neither");
        }
        await verify(openSubtitlesClient(next));
      }

      await db.transaction(async (tx) => {
        for (const { key, value } of entries) {
          // null = zurück auf den Standard
          await tx.delete(serverSettings).where(eq(serverSettings.key, key)).run();
          if (value !== null) await tx.insert(serverSettings).values({ key, value }).run();
        }
      });
      await load();
    },
  };
}
