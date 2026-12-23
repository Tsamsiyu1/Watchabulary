import { eq, inArray, notInArray } from "drizzle-orm";
import { z } from "zod";

import { createTmdbClient, TmdbError, type TmdbClient } from "../artwork/tmdb.js";
import { BookOrbitError, createBookOrbitClient, type BookOrbitClient } from "../bookorbit/client.js";
import { checkOidcIssuer, normalizeIssuer, type OidcSettings } from "../auth/oidc.js";
import type { Db } from "../db/index.js";
import { autoImportModes, type AutoImportMode } from "../import/auto-import.js";
import { serverSettings, users } from "../db/schema.js";
import { createJellyfinClient, JellyfinError, type JellyfinClient, type JellyfinSession } from "../jellyfin/client.js";
import { DEFAULT_SCENE_SETTINGS, MAX_SCENE_MARGIN, videoQualities, type SceneSettings } from "../jellyfin/scene.js";
import { learningLanguages, type LearningLanguage } from "../languages.js";
import { createJimakuClient } from "../subtitle-providers/jimaku.js";
import { createOpenSubtitlesClient } from "../subtitle-providers/opensubtitles.js";
import { SubtitleProviderError, type SubtitleProvider } from "../subtitle-providers/provider.js";
import { createDeeplClient, DeeplError, type DeeplClient } from "../translation/deepl.js";

export interface ServerSettingsValues extends SceneSettings {
  /** Dürfen auch Nutzer ohne Admin-Rechte ganze Folgen und Filme schauen, die für sie freigegeben sind? */
  watchForEveryone: boolean;
  /** Dürfen sich neue Nutzer selbst registrieren? */
  allowRegistration: boolean;
  /** Sprachen, die man auf diesem Server lernen kann, mindestens eine */
  activeLanguages: LearningLanguage[];
  jellyfinUrl: string | null;
  /** Zugang für Importe, Bilder und Szenen aller Nutzer */
  jellyfinApiKey: string | null;
  /** Neue Folgen aus Jellyfin von selbst importieren */
  autoImport: AutoImportMode;
  /** Nur für diese Serien (media.id), null = für alle, auch später dazukommende */
  autoImportSeries: number[] | null;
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
  /** BookOrbit: Bücher importieren */
  bookorbitUrl: string | null;
  bookorbitApiKey: string | null;
  /** OpenID Connect, z. B. Authentik */
  oidcIssuer: string | null;
  oidcClientId: string | null;
  oidcClientSecret: string | null;
  /** Beschriftung auf der Anmeldeseite */
  oidcName: string;
  /** Legt die erste Anmeldung über OIDC ein Konto an, auch bei geschlossener Registrierung? */
  oidcAllowSignUp: boolean;
  /** Adresse, unter der Nutzer die App aufrufen, für die Rückkehr vom OIDC-Anbieter */
  publicUrl: string | null;
}

const KEYS = [
  "allowRegistration",
  "activeLanguages",
  "jellyfinUrl",
  "jellyfinApiKey",
  "autoImport",
  "autoImportSeries",
  "tmdbApiKey",
  "tmdbLanguage",
  "jimakuApiKey",
  "openSubtitlesApiKey",
  "openSubtitlesUsername",
  "openSubtitlesPassword",
  "deeplApiKey",
  "bookorbitUrl",
  "bookorbitApiKey",
  "oidcIssuer",
  "oidcClientId",
  "oidcClientSecret",
  "oidcName",
  "oidcAllowSignUp",
  "publicUrl",
  "videoQuality",
  "sceneLeadIn",
  "sceneLeadOut",
  "watchForEveryone",
] as const;
const DEFAULTS: ServerSettingsValues = {
  allowRegistration: true,
  activeLanguages: [...learningLanguages],
  jellyfinUrl: null,
  jellyfinApiKey: null,
  autoImport: "tracks",
  autoImportSeries: null,
  tmdbApiKey: null,
  tmdbLanguage: "en-US",
  jimakuApiKey: null,
  openSubtitlesApiKey: null,
  openSubtitlesUsername: null,
  openSubtitlesPassword: null,
  deeplApiKey: null,
  bookorbitUrl: null,
  bookorbitApiKey: null,
  oidcIssuer: null,
  oidcClientId: null,
  oidcClientSecret: null,
  oidcName: "Single sign-on",
  oidcAllowSignUp: true,
  publicUrl: null,
  ...DEFAULT_SCENE_SETTINGS,
  watchForEveryone: false,
};

/**
 * Anmeldung mit einem Jellyfin-Konto aus Versionen vor dem API-Schlüssel. Sie gilt weiter, bis ein Schlüssel
 * eingetragen ist. Neue gibt es nicht: Jellyfin beendet sie, sobald sich eine zweite Installation mit demselben
 * Konto anmeldet.
 */
const JELLYFIN_LOGIN = "jellyfinLogin";
const JELLYFIN_DEVICE = "watchabulary-shared";

interface JellyfinLogin {
  /** Server, für den das Token gilt */
  url: string;
  userId: string;
  userName: string;
  accessToken: string;
}

const emptyToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);

const MARGIN_ERROR = `Seconds before and after a line: 0 to ${MAX_SCENE_MARGIN}`;
const marginSchema = z.number(MARGIN_ERROR).min(0, MARGIN_ERROR).max(MAX_SCENE_MARGIN, MARGIN_ERROR);

const patchSchema = z.strictObject({
  allowRegistration: z.boolean().optional(),
  activeLanguages: z
    .array(z.enum(learningLanguages, "Unknown language"))
    .min(1, "At least one language must stay active")
    // Immer in derselben Reihenfolge und jede nur einmal
    .transform((active) => learningLanguages.filter((language) => active.includes(language)))
    .optional(),
  jellyfinUrl: z
    .preprocess(emptyToNull, z.url({ protocol: /^https?$/, error: "Jellyfin URL must start with http:// or https://" }).nullable())
    .optional(),
  jellyfinApiKey: z
    .preprocess(emptyToNull, z.string().trim().max(200).regex(/^[\w-]+$/, "This does not look like a Jellyfin API key").nullable())
    .optional(),
  autoImport: z.enum(autoImportModes, "Unknown setting for new episodes").optional(),
  autoImportSeries: z.array(z.number().int().positive()).max(10_000).nullable().optional(),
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
  bookorbitUrl: z
    .preprocess(emptyToNull, z.url({ protocol: /^https?$/, error: "BookOrbit URL must start with http:// or https://" }).nullable())
    .optional(),
  bookorbitApiKey: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  oidcIssuer: z
    .preprocess(emptyToNull, z.url({ protocol: /^https?$/, error: "Issuer URL must start with http:// or https://" }).nullable())
    .optional(),
  oidcClientId: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  oidcClientSecret: z.preprocess(emptyToNull, z.string().trim().max(1000).nullable()).optional(),
  oidcName: z.preprocess(emptyToNull, z.string().trim().max(50, "Button label: at most 50 characters").nullable()).optional(),
  oidcAllowSignUp: z.boolean().nullable().optional(),
  publicUrl: z
    .preprocess(emptyToNull, z.url({ protocol: /^https?$/, error: "Watchabulary URL must start with http:// or https://" }).nullable())
    .optional(),
  videoQuality: z.enum(videoQualities, "Unknown video quality").optional(),
  sceneLeadIn: marginSchema.optional(),
  sceneLeadOut: marginSchema.optional(),
  watchForEveryone: z.boolean().optional(),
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
  let jellyfinLogin: JellyfinLogin | null;
  let tmdb: TmdbClient | null;
  let subtitleProviders: SubtitleProvider[];
  let deepl: DeeplClient | null;
  let bookorbit: BookOrbitClient | null;
  let oidc: OidcSettings | null;

  const tmdbClient = (key: string, language: string) => createTmdbClient(key, { language, fetch: doFetch });

  const deeplClient = (apiKey: string) => createDeeplClient({ apiKey, fetch: doFetch });

  const bookorbitClient = ({ bookorbitUrl: url, bookorbitApiKey: apiKey }: ServerSettingsValues) =>
    url && apiKey ? createBookOrbitClient({ url: url.replace(/\/+$/, ""), apiKey, fetch: doFetch }) : null;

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
    const rows = await db.select().from(serverSettings).where(inArray(serverSettings.key, [...KEYS, JELLYFIN_LOGIN])).all();
    values = { ...DEFAULTS, ...Object.fromEntries(rows.filter((row) => row.key !== JELLYFIN_LOGIN).map((row) => [row.key, row.value])), ...env };
    jellyfin = values.jellyfinUrl ? createJellyfinClient(values.jellyfinUrl, { fetch: doFetch }) : null;
    const login = rows.find((row) => row.key === JELLYFIN_LOGIN)?.value as JellyfinLogin | undefined;
    // Das Token darf an keinen anderen Server gehen, auch wenn JELLYFIN_URL geändert wurde
    jellyfinLogin = login && login.url === jellyfin?.url ? login : null;
    tmdb = values.tmdbApiKey ? tmdbClient(values.tmdbApiKey, values.tmdbLanguage) : null;
    subtitleProviders = [jimakuClient(values), openSubtitlesClient(values)].filter((provider) => provider !== null);
    deepl = values.deeplApiKey ? deeplClient(values.deeplApiKey) : null;
    bookorbit = bookorbitClient(values);
    const { oidcIssuer, oidcClientId, oidcClientSecret } = values;
    oidc =
      oidcIssuer && oidcClientId && oidcClientSecret
        ? {
            issuer: normalizeIssuer(oidcIssuer),
            clientId: oidcClientId,
            clientSecret: oidcClientSecret,
            name: values.oidcName,
            allowSignUp: values.oidcAllowSignUp,
            publicUrl: values.publicUrl,
          }
        : null;
  }
  await load();

  /** Token in Jellyfin ungültig machen. Klappt das nicht, wird es trotzdem vergessen. */
  async function revoke(client: JellyfinClient | null, session: JellyfinSession | null) {
    if (client && session) {
      await client.fetchRaw(session, "/Sessions/Logout", { method: "POST", signal: AbortSignal.timeout(5_000) }).catch(() => {});
    }
  }

  const sessionOf = (login: JellyfinLogin | null): JellyfinSession | null =>
    login && { userId: login.userId, accessToken: login.accessToken, deviceId: JELLYFIN_DEVICE };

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

  const apiKeySession = (apiKey: string): JellyfinSession => ({ userId: null, accessToken: apiKey });

  async function checkJellyfinKey(url: string, apiKey: string) {
    let response;
    try {
      const client = createJellyfinClient(url, { fetch: doFetch });
      response = await client.fetchRaw(apiKeySession(apiKey), "/System/Info", { signal: AbortSignal.timeout(8_000) });
      await response.body?.cancel();
    } catch (error) {
      throw error instanceof JellyfinError ? new SettingsError(error.message) : error;
    }
    if (response.status === 401 || response.status === 403) throw new SettingsError("Jellyfin rejected the API key");
    if (!response.ok) throw new SettingsError(`Jellyfin responded with ${response.status}`);
  }

  return {
    get values(): Readonly<ServerSettingsValues> {
      return values;
    },
    get jellyfin() {
      return jellyfin;
    },
    /** Gemeinsamer Zugang zu Jellyfin, null solange kein Admin einen API-Schlüssel eingetragen hat */
    get jellyfinSession() {
      return jellyfin && values.jellyfinApiKey ? apiKeySession(values.jellyfinApiKey) : sessionOf(jellyfinLogin);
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
    get bookorbit() {
      return bookorbit;
    },
    get oidc() {
      return oidc;
    },

    /** Für die Einstellungsseite. Schlüssel und Passwort verlassen den Server nicht. */
    describe() {
      const { jellyfinApiKey, tmdbApiKey, jimakuApiKey, openSubtitlesApiKey, openSubtitlesPassword, deeplApiKey, bookorbitApiKey, oidcClientSecret, ...rest } = values;
      return {
        ...rest,
        jellyfinApiKeySet: jellyfinApiKey !== null,
        /** Konto einer Anmeldung von früher, solange sie noch gebraucht wird */
        jellyfinAccount: jellyfinApiKey === null ? (jellyfinLogin?.userName ?? null) : null,
        tmdbConfigured: tmdbApiKey !== null,
        jimakuConfigured: jimakuApiKey !== null,
        openSubtitlesConfigured: openSubtitlesApiKey !== null,
        openSubtitlesPasswordSet: openSubtitlesPassword !== null,
        deeplConfigured: deeplApiKey !== null,
        bookorbitConfigured: bookorbit !== null,
        oidcClientSecretSet: oidcClientSecret !== null,
        oidcConfigured: oidc !== null,
        locked: KEYS.filter((key) => key in env),
      };
    },

    /** Prüft und speichert die übergebenen Einstellungen, alle oder keine. */
    async update(input: unknown) {
      const parsed = patchSchema.safeParse(input);
      if (!parsed.success) throw new SettingsError(parsed.error.issues[0]?.message ?? "Invalid settings");
      const patch = parsed.data;
      if (patch.jellyfinUrl) patch.jellyfinUrl = patch.jellyfinUrl.trim().replace(/\/+$/, "");
      if (patch.bookorbitUrl) patch.bookorbitUrl = patch.bookorbitUrl.trim().replace(/\/+$/, "");
      if (patch.oidcIssuer) patch.oidcIssuer = normalizeIssuer(patch.oidcIssuer);
      if (patch.publicUrl) patch.publicUrl = new URL(patch.publicUrl).origin;

      const entries = KEYS.filter((key) => patch[key] !== undefined).map((key) => ({ key, value: patch[key] as unknown }));
      const locked = entries.find(({ key }) => key in env);
      if (locked) throw new SettingsError(`${locked.key} is set by an environment variable`);

      const newServer = patch.jellyfinUrl !== undefined && patch.jellyfinUrl !== values.jellyfinUrl;
      if (newServer && patch.jellyfinUrl) await checkJellyfin(patch.jellyfinUrl);
      if (patch.jellyfinApiKey) {
        const url = patch.jellyfinUrl === undefined ? values.jellyfinUrl : patch.jellyfinUrl;
        if (!url) throw new SettingsError("Enter the Jellyfin server URL");
        await checkJellyfinKey(url, patch.jellyfinApiKey);
      } else if (newServer && !("jellyfinApiKey" in env) && patch.jellyfinApiKey === undefined) {
        // Der gespeicherte Schlüssel darf an keinen anderen Server gehen
        entries.push({ key: "jellyfinApiKey", value: null });
      }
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

      if (patch.bookorbitUrl || patch.bookorbitApiKey) {
        const next = { ...values, ...patch } as ServerSettingsValues;
        // Der gespeicherte Schlüssel darf an keinen anderen Server gehen
        if (patch.bookorbitUrl && patch.bookorbitUrl !== values.bookorbitUrl && !patch.bookorbitApiKey) next.bookorbitApiKey = null;
        const client = bookorbitClient(next);
        if (!client) throw new SettingsError("Enter the BookOrbit URL and an API key");
        try {
          await client.verify();
        } catch (error) {
          throw error instanceof BookOrbitError ? new SettingsError(error.message) : error;
        }
      }

      if (entries.some(({ key, value }) => key.startsWith("oidc") && value !== null)) {
        const next = { ...values, ...patch };
        if (!next.oidcIssuer || !next.oidcClientId || !next.oidcClientSecret) {
          throw new SettingsError("Enter the issuer URL, client ID and client secret");
        }
        const problem = await checkOidcIssuer(normalizeIssuer(next.oidcIssuer), doFetch);
        if (problem) throw new SettingsError(problem);
      }

      const [oldJellyfin, oldLogin] = [jellyfin, jellyfinLogin];
      // Die Anmeldung von früher gilt nur für den bisherigen Server, und mit einem Schlüssel braucht es sie nicht mehr
      const dropLogin = newServer || patch.jellyfinApiKey !== undefined;
      await db.transaction(async (tx) => {
        if (dropLogin) await tx.delete(serverSettings).where(eq(serverSettings.key, JELLYFIN_LOGIN)).run();
        for (const { key, value } of entries) {
          // null = zurück auf den Standard
          await tx.delete(serverSettings).where(eq(serverSettings.key, key)).run();
          if (value !== null) await tx.insert(serverSettings).values({ key, value }).run();
        }
        // Wer eine abgeschaltete Sprache lernt, wählt neu. Der Lernstand bleibt und ist wieder da, wenn sie zurückkommt.
        if (patch.activeLanguages) {
          await tx.update(users).set({ learningLanguage: null }).where(notInArray(users.learningLanguage, patch.activeLanguages)).run();
        }
      });
      await load();
      if (dropLogin) await revoke(oldJellyfin, sessionOf(oldLogin));
    },
  };
}
