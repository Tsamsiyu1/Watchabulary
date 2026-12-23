/**
 * Minimaler TMDB-Client (The Movie Database) für Poster und Standbilder.
 * Optional: nur aktiv mit TMDB_API_KEY (v3-API-Key oder v4-Lesetoken).
 */
export interface TmdbSearchResult {
  id: number;
  title: string;
  posterPath: string | null;
}

export interface TmdbSeason {
  posterPath: string | null;
  episodes: { number: number; stillPath: string | null }[];
}

export interface TmdbClient {
  search(type: "tv" | "movie", query: string): Promise<TmdbSearchResult | null>;
  details(type: "tv" | "movie", id: number): Promise<TmdbSearchResult | null>;
  season(tvId: number, season: number): Promise<TmdbSeason | null>;
  /** Altersfreigaben wie "16" oder "TV-14", die des eingestellten Landes zuerst, dann Deutschland und USA */
  ratings(type: "tv" | "movie", id: number): Promise<string[]>;
}

export class TmdbError extends Error {}

const API = "https://api.themoviedb.org/3";
export const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p";

export function createTmdbClient(
  apiKey: string,
  options: { language?: string; fetch?: typeof fetch } = {},
): TmdbClient {
  const doFetch = options.fetch ?? fetch;
  const language = options.language ?? "en-US";
  // v4-Lesetokens sind lange JWTs, v3-Keys 32 Hex-Zeichen
  const bearer = apiKey.length > 40;

  async function get<T>(path: string, params: Record<string, string> = {}): Promise<T | null> {
    const query = new URLSearchParams({ language, ...params, ...(bearer ? {} : { api_key: apiKey }) });
    let response: Response;
    try {
      response = await doFetch(`${API}${path}?${query}`, {
        headers: bearer ? { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } : { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new TmdbError(`TMDB is unreachable: ${(error as Error).message}`);
    }
    if (response.status === 404) return null;
    if (response.status === 401) throw new TmdbError("TMDB rejected the API key");
    if (!response.ok) throw new TmdbError(`TMDB responded with ${response.status}`);
    return (await response.json()) as T;
  }

  type Raw = { id: number; name?: string; title?: string; poster_path?: string | null };
  const toResult = (raw: Raw): TmdbSearchResult => ({
    id: raw.id,
    title: raw.name ?? raw.title ?? "",
    posterPath: raw.poster_path ?? null,
  });

  return {
    async search(type, query) {
      const body = await get<{ results?: Raw[] }>(`/search/${type}`, { query });
      const first = body?.results?.[0];
      return first ? toResult(first) : null;
    },
    async details(type, id) {
      const body = await get<Raw>(`/${type}/${id}`);
      return body ? toResult(body) : null;
    },
    async season(tvId, season) {
      const body = await get<{ poster_path?: string | null; episodes?: { episode_number: number; still_path?: string | null }[] }>(
        `/tv/${tvId}/season/${season}`,
      );
      if (!body) return null;
      return {
        posterPath: body.poster_path ?? null,
        episodes: (body.episodes ?? []).map((e) => ({ number: e.episode_number, stillPath: e.still_path ?? null })),
      };
    },
    async ratings(type, id) {
      type Country = { iso_3166_1: string; rating?: string; release_dates?: { certification?: string }[] };
      const body = await get<{ results?: Country[] }>(`/${type}/${id}/${type === "tv" ? "content_ratings" : "release_dates"}`);
      const countries = [language.split("-")[1], "DE", "US"];
      const rank = (country: Country) => (countries.indexOf(country.iso_3166_1) + countries.length + 1) % (countries.length + 1);
      return (body?.results ?? [])
        .sort((a, b) => rank(a) - rank(b))
        .flatMap((country) => [country.rating, ...(country.release_dates ?? []).map((release) => release.certification)])
        .filter((rating) => rating !== undefined && rating !== "") as string[];
    },
  };
}
