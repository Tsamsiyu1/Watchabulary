import type { RemoteSubtitle } from "../jellyfin/client.js";
import { decodeSubtitleFile } from "../lib/subtitles/decode.js";
import { SubtitleProviderError, type SubtitleProvider } from "./provider.js";

/**
 * Client für Jimaku (https://jimaku.cc), eine Sammlung japanischer Untertitel.
 * Ein Eintrag entspricht einem Film oder einer Staffel und enthält Dateien.
 */
const SITE = "https://jimaku.cc";
const USER_AGENT = "Watchabulary v0.1.0";

/** Eintrag und Dateiname. Die Adresse kommt beim Laden immer neu von Jimaku. */
const ID = /^jm_(\d{1,12})_(.{1,400})$/su;
/** Archive (ZIP, 7z) werden nicht entpackt */
const TEXT_FILE = /\.(srt|ass|ssa|vtt)$/i;
const MAX_FILE_SIZE = 10_000_000;
/** Jede Dateiliste ist eine Anfrage, und Jimaku begrenzt die Anfragen */
const MAX_ENTRIES = 6;

interface Entry {
  id: number;
  name: string;
}

interface FileEntry {
  name: string;
  url: string;
  size: number;
}

export function createJimakuClient(options: { apiKey: string; fetch?: typeof fetch }): SubtitleProvider {
  const doFetch = options.fetch ?? fetch;

  async function send(url: string, headers: Record<string, string> = {}): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(url, { headers: { "User-Agent": USER_AGENT, ...headers }, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new SubtitleProviderError(`Jimaku is unreachable: ${(error as Error).message}`);
    }
    if (response.status === 429) throw new SubtitleProviderError("Too many requests to Jimaku. Try again in a moment.");
    return response;
  }

  async function api<T>(path: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
    const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
    const response = await send(`${SITE}/api${path}?${query}`, { Authorization: options.apiKey });
    if (response.status === 401 || response.status === 403) throw new SubtitleProviderError("Jimaku rejected the API key");
    if (!response.ok) throw new SubtitleProviderError(`Jimaku responded with ${response.status}`);
    return (await response.json()) as T;
  }

  const files = async (entryId: number, params: { episode?: number } = {}) =>
    (await api<FileEntry[]>(`/entries/${entryId}/files`, params)).filter(
      (file) => TEXT_FILE.test(file.name) && file.size <= MAX_FILE_SIZE,
    );

  return {
    name: "Jimaku",
    languages: ["ja"],
    owns: (id) => ID.test(id),

    async search({ type, title, originalTitle, tmdbId, anilistId, season, episode }) {
      const isEpisode = type === "episode";
      // Ohne Folgennummer kämen alle Dateien der Staffel
      if (isEpisode && episode === null) return [];

      // Erst eindeutige IDs, dann Titel. Jimaku trennt Anime und Realfilm.
      const criteria: Record<string, string>[] = [];
      // Bei AniList ist jede Staffel eine eigene Serie, die ID der Serie meint die erste
      if (anilistId && (season ?? 1) === 1) criteria.push({ anilist_id: anilistId });
      if (tmdbId) criteria.push({ tmdb_id: `${isEpisode ? "tv" : "movie"}:${tmdbId}` });
      for (const query of new Set([originalTitle, title])) if (query) criteria.push({ query });
      const attempts = [true, false].flatMap((anime) => criteria.map((c) => ({ ...c, anime })));

      const seen = new Set<number>();
      for (const params of attempts) {
        const found: RemoteSubtitle[] = [];
        for (const entry of await api<Entry[]>("/entries/search", params)) {
          if (seen.size >= MAX_ENTRIES) break;
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          for (const file of await files(entry.id, isEpisode ? { episode: episode! } : {})) {
            found.push({
              id: `jm_${entry.id}_${file.name}`,
              name: file.name,
              title: entry.name,
              provider: "Jimaku",
              downloads: null,
              hashMatch: false,
              hearingImpaired: false,
              forced: false,
              machineTranslated: false,
            });
          }
        }
        if (found.length > 0) return found;
      }
      return [];
    },

    async download(id) {
      const [, entryId, name] = ID.exec(id) ?? [];
      if (!entryId) throw new SubtitleProviderError("Invalid subtitle ID");
      const file = (await files(Number(entryId))).find((f) => f.name === name);
      if (!file) throw new SubtitleProviderError("This file is no longer available on Jimaku");
      const url = URL.canParse(file.url, SITE) ? new URL(file.url, SITE) : null;
      if (url?.origin !== SITE) throw new SubtitleProviderError("Unexpected response from Jimaku");
      const response = await send(url.href);
      if (!response.ok) throw new SubtitleProviderError(`Subtitles could not be downloaded (${response.status})`);
      return decodeSubtitleFile(new Uint8Array(await response.arrayBuffer()), "ja");
    },

    async verify() {
      await api("/entries/search", { query: "conan" });
    },
  };
}
