import type { RemoteSubtitle } from "../jellyfin/client.js";
import { learningLanguages, type LearningLanguage } from "../languages.js";
import { decodeSubtitleFile } from "../lib/subtitles/decode.js";
import { SubtitleProviderError, type SubtitleProvider } from "./provider.js";

/**
 * Client für die REST-API von OpenSubtitles.com. Nötig ist ein API-Key,
 * ein Konto ist optional und erhöht nur das Download-Limit pro Tag.
 */
const DEFAULT_HOST = "api.opensubtitles.com";
const HOSTS = new Set([DEFAULT_HOST, "vip-api.opensubtitles.com"]);
/** Verlangt die API in der Form "App vVersion" */
const USER_AGENT = "Watchabulary v0.1.0";

const ID = /^os_(\d{1,12})$/;

type Params = Record<string, string | number | null>;

interface RawSubtitle {
  attributes?: {
    release?: string | null;
    download_count?: number;
    hearing_impaired?: boolean;
    foreign_parts_only?: boolean;
    ai_translated?: boolean;
    machine_translated?: boolean;
    feature_details?: { title?: string; parent_title?: string; season_number?: number; episode_number?: number };
    files?: { file_id?: number; file_name?: string | null }[];
  };
}

export function createOpenSubtitlesClient(options: {
  apiKey: string;
  username?: string | null;
  password?: string | null;
  fetch?: typeof fetch;
}): SubtitleProvider {
  const { apiKey, username, password } = options;
  const doFetch = options.fetch ?? fetch;
  let login: Promise<{ token: string; host: string }> | null = null;

  async function send(url: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new SubtitleProviderError(`OpenSubtitles is unreachable: ${(error as Error).message}`);
    }
    if (response.status === 429) throw new SubtitleProviderError("Too many requests to OpenSubtitles. Try again in a moment.");
    return response;
  }

  function api(host: string, path: string, token: string | null, body?: object) {
    return send(`https://${host}/api/v1${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        "Api-Key": apiKey,
        "User-Agent": USER_AGENT,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  function check(response: Response) {
    if (response.status === 401 || response.status === 403) throw new SubtitleProviderError("OpenSubtitles rejected the API key");
    if (!response.ok) throw new SubtitleProviderError(`OpenSubtitles responded with ${response.status}`);
  }

  /**
   * Einmal anmelden und das Token behalten. Auch falsche Zugangsdaten werden
   * gemerkt: Die API verlangt, damit nicht weiter anzufragen.
   */
  function session() {
    if (!username || !password) return Promise.resolve({ token: null, host: DEFAULT_HOST });
    login ??= (async () => {
      const response = await api(DEFAULT_HOST, "/login", null, { username, password });
      if (response.status === 400 || response.status === 401) {
        throw new SubtitleProviderError("OpenSubtitles rejected the username or password");
      }
      check(response);
      const { token, base_url: host } = (await response.json()) as { token?: string; base_url?: string };
      if (!token) throw new SubtitleProviderError("Unexpected response from OpenSubtitles");
      return { token, host: host && HOSTS.has(host) ? host : DEFAULT_HOST };
    })();
    return login;
  }

  async function find(params: Params, language: LearningLanguage): Promise<RawSubtitle[]> {
    // Sortiert und klein geschrieben, sonst leitet die API um
    const query = new URLSearchParams(
      Object.entries({ ...params, languages: language })
        .filter(([, value]) => value !== null)
        .map(([key, value]): [string, string] => [key, String(value).toLowerCase()])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    const response = await api(DEFAULT_HOST, `/subtitles?${query}`, null);
    check(response);
    return ((await response.json()) as { data?: RawSubtitle[] }).data ?? [];
  }

  const numericId = (id: string | null) => Number(id?.replace(/^tt/i, "")) || null;

  return {
    name: "OpenSubtitles",
    languages: learningLanguages,
    owns: (id) => ID.test(id),

    async search({ language, type, title, year, season, episode, ...ids }) {
      const isEpisode = type === "episode";
      const imdbId = numericId(ids.imdbId);
      const tmdbId = numericId(ids.tmdbId);
      const position: Params = isEpisode ? { season_number: season, episode_number: episode } : {};
      const prefix = isEpisode ? "parent_" : "";

      // Erst über die eindeutige ID, dann über den Titel
      const attempts: Params[] = [];
      if (imdbId) attempts.push({ [`${prefix}imdb_id`]: imdbId, ...position });
      if (tmdbId) attempts.push({ [`${prefix}tmdb_id`]: tmdbId, ...position });
      if (title) attempts.push({ query: title, type, ...(isEpisode ? position : { year }) });

      for (const params of attempts) {
        const found = (await find(params, language)).flatMap(({ attributes: a }): RemoteSubtitle[] => {
          const file = a?.files?.[0];
          // Mehrteilige Untertitel (CD1/CD2) passen nicht zu einer einzelnen Datei
          if (!a || !file?.file_id || a.files?.length !== 1) return [];
          const details = a.feature_details;
          if (isEpisode && details) {
            if (season !== null && details.season_number != null && details.season_number !== season) return [];
            if (episode !== null && details.episode_number != null && details.episode_number !== episode) return [];
          }
          return [
            {
              id: `os_${file.file_id}`,
              name: a.release || file.file_name || "Untitled",
              title: details?.parent_title || details?.title || null,
              provider: "OpenSubtitles",
              downloads: a.download_count ?? null,
              hashMatch: false,
              hearingImpaired: a.hearing_impaired ?? false,
              forced: a.foreign_parts_only ?? false,
              machineTranslated: Boolean(a.ai_translated || a.machine_translated),
            },
          ];
        });
        if (found.length > 0) return found;
      }
      return [];
    },

    async download(id, language) {
      const fileId = Number(ID.exec(id)?.[1]);
      if (!fileId) throw new SubtitleProviderError("Invalid subtitle ID");
      const request = async () => {
        const { token, host } = await session();
        return api(host, "/download", token, { file_id: fileId });
      };
      let response = await request();
      if (response.status === 401 && login) {
        // Token abgelaufen (nach 24 Stunden): einmal neu anmelden
        login = null;
        response = await request();
      }
      if (response.status === 406) {
        const { reset_time: reset } = (await response.json().catch(() => ({}))) as { reset_time?: string };
        const hint = username ? "" : " An OpenSubtitles account in the server settings raises the limit.";
        throw new SubtitleProviderError(`The daily OpenSubtitles download limit is reached${reset ? ` (resets in ${reset})` : ""}.${hint}`);
      }
      check(response);
      const { link } = (await response.json()) as { link?: string };
      const url = link && URL.canParse(link) ? new URL(link) : null;
      if (url?.protocol !== "https:" || !/(^|\.)opensubtitles\.(com|org)$/.test(url.hostname)) {
        throw new SubtitleProviderError("Unexpected response from OpenSubtitles");
      }
      const file = await send(url.href, { headers: { "User-Agent": USER_AGENT } });
      if (!file.ok) throw new SubtitleProviderError(`Subtitles could not be downloaded (${file.status})`);
      return decodeSubtitleFile(new Uint8Array(await file.arrayBuffer()), language);
    },

    async verify() {
      await find({ query: "conan", type: "movie" }, "ja");
      await session();
    },
  };
}
