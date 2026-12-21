/**
 * Minimaler Jellyfin-Client. Wird erweitert, sobald Bibliothek,
 * Untertitel und Player dazukommen.
 */
export interface JellyfinAuthResult {
  userId: string;
  userName: string;
  accessToken: string;
}

/** Angemeldeter Jellyfin-Nutzer (aus der Kontoverknüpfung). */
export interface JellyfinSession {
  userId: string;
  accessToken: string;
}

export interface JellyfinItem {
  id: string;
  name: string;
  /** "Series", "Movie" oder "Episode" */
  type: string;
  year: number | null;
  seriesName: string | null;
  season: number | null;
  episode: number | null;
  /** Hat Jellyfin ein Vorschaubild? */
  hasImage: boolean;
  /** Bei Folgen: Serie und Staffel in Jellyfin */
  seriesId: string | null;
  seasonId: string | null;
}

export interface JellyfinSubtitleTrack {
  index: number;
  language: string | null;
  title: string;
  codec: string;
  external: boolean;
  isDefault: boolean;
  /** Bild-Untertitel (PGS, VobSub) lassen sich nicht als Text holen */
  textBased: boolean;
}

export interface JellyfinMediaSource {
  id: string;
  name: string;
  subtitles: JellyfinSubtitleTrack[];
  /** Index der japanischen Tonspur, falls vorhanden */
  japaneseAudioIndex: number | null;
}

export interface JellyfinClient {
  /** Basis-URL des Servers, z. B. https://jellyfin.example.org */
  readonly url: string;
  authenticate(username: string, password: string): Promise<JellyfinAuthResult | null>;
  /** Serien und Filme suchen (leere Suche: zuletzt hinzugefügte) */
  searchLibrary(session: JellyfinSession, search: string): Promise<JellyfinItem[]>;
  episodes(session: JellyfinSession, seriesId: string): Promise<JellyfinItem[]>;
  item(session: JellyfinSession, itemId: string): Promise<JellyfinItem | null>;
  mediaSources(session: JellyfinSession, itemId: string): Promise<JellyfinMediaSource[]>;
  /** Untertitelspur als Text (ASS oder SRT), Jellyfin extrahiert sie bei Bedarf aus der MKV */
  subtitle(session: JellyfinSession, itemId: string, mediaSourceId: string, track: JellyfinSubtitleTrack): Promise<string>;
  /** Rohe Anfrage an Jellyfin mit dem Token im Header (für den Video-Proxy) */
  fetchRaw(session: JellyfinSession, path: string, init?: RequestInit): Promise<Response>;
}

/** Text-Untertitel, die Jellyfin als Datei ausliefern kann. */
const TEXT_CODECS = new Set(["ass", "ssa", "subrip", "srt", "webvtt", "vtt", "mov_text", "text", "ttml"]);

const CLIENT_NAME = "Watchabulary";
const CLIENT_VERSION = "0.1.0";

/** Authorization-Header im Jellyfin-Format. */
export function authorizationHeader(deviceId: string, token?: string): string {
  const parts = [
    `Client="${CLIENT_NAME}"`,
    `Device="Watchabulary Server"`,
    `DeviceId="${deviceId}"`,
    `Version="${CLIENT_VERSION}"`,
  ];
  if (token) parts.push(`Token="${token}"`);
  return `MediaBrowser ${parts.join(", ")}`;
}

export class JellyfinError extends Error {}

interface RawItem {
  Id: string;
  Name?: string;
  Type?: string;
  ProductionYear?: number;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  ImageTags?: Record<string, string>;
  SeriesId?: string;
  SeasonId?: string;
}

const toItem = (raw: RawItem): JellyfinItem => ({
  id: raw.Id,
  name: raw.Name ?? "",
  type: raw.Type ?? "",
  year: raw.ProductionYear ?? null,
  seriesName: raw.SeriesName ?? null,
  season: raw.ParentIndexNumber ?? null,
  episode: raw.IndexNumber ?? null,
  hasImage: Boolean(raw.ImageTags?.Primary),
  seriesId: raw.SeriesId ?? null,
  seasonId: raw.SeasonId ?? null,
});

interface RawStream {
  Index: number;
  Type: string;
  Codec?: string;
  Language?: string;
  DisplayTitle?: string;
  Title?: string;
  IsExternal?: boolean;
  IsDefault?: boolean;
  IsTextSubtitleStream?: boolean;
}

const isJapanese = (language: string | undefined) => /^(ja|jpn|jp|japanese)$/i.test(language ?? "");

export function createJellyfinClient(
  url: string,
  options: { deviceId?: string; fetch?: typeof fetch } = {},
): JellyfinClient {
  const baseUrl = url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const deviceId = options.deviceId ?? "watchabulary-server";

  async function call(session: JellyfinSession, path: string, init: RequestInit = {}) {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), Authorization: authorizationHeader(deviceId, session.accessToken) },
      });
    } catch (error) {
      throw new JellyfinError(`Jellyfin nicht erreichbar: ${(error as Error).message}`);
    }
    return response;
  }

  async function json<T>(session: JellyfinSession, path: string): Promise<T> {
    const response = await call(session, path, { signal: AbortSignal.timeout(15_000) });
    if (response.status === 401) throw new JellyfinError("Jellyfin-Anmeldung abgelaufen. Verknüpfe dein Konto neu.");
    if (!response.ok) throw new JellyfinError(`Jellyfin antwortet mit ${response.status}`);
    return (await response.json()) as T;
  }

  const query = (params: Record<string, string | number | boolean | undefined>) =>
    new URLSearchParams(
      Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== "")
        .map(([key, value]) => [key, String(value)]),
    ).toString();

  return {
    url: baseUrl,

    async searchLibrary(session, search) {
      const params = query({
        userId: session.userId,
        IncludeItemTypes: "Series,Movie",
        Recursive: true,
        SearchTerm: search.trim() || undefined,
        SortBy: search.trim() ? "SortName" : "DateCreated",
        SortOrder: search.trim() ? "Ascending" : "Descending",
        Fields: "ProductionYear",
        Limit: 40,
      });
      const body = await json<{ Items?: RawItem[] }>(session, `/Items?${params}`);
      return (body.Items ?? []).map(toItem);
    },

    async episodes(session, seriesId) {
      const params = query({ userId: session.userId, Fields: "ProductionYear" });
      const body = await json<{ Items?: RawItem[] }>(session, `/Shows/${encodeURIComponent(seriesId)}/Episodes?${params}`);
      return (body.Items ?? []).map(toItem);
    },

    async item(session, itemId) {
      const response = await call(session, `/Items/${encodeURIComponent(itemId)}?${query({ userId: session.userId })}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new JellyfinError(`Jellyfin antwortet mit ${response.status}`);
      return toItem((await response.json()) as RawItem);
    },

    async mediaSources(session, itemId) {
      const body = await json<{ MediaSources?: { Id: string; Name?: string; MediaStreams?: RawStream[] }[] }>(
        session,
        `/Items/${encodeURIComponent(itemId)}/PlaybackInfo?${query({ userId: session.userId })}`,
      );
      return (body.MediaSources ?? []).map((source) => {
        const streams = source.MediaStreams ?? [];
        const audio = streams.find((s) => s.Type === "Audio" && isJapanese(s.Language));
        return {
          id: source.Id,
          name: source.Name ?? "",
          japaneseAudioIndex: audio ? audio.Index : null,
          subtitles: streams
            .filter((s) => s.Type === "Subtitle")
            .map((s) => ({
              index: s.Index,
              language: s.Language ?? null,
              title: s.DisplayTitle ?? s.Title ?? `Spur ${s.Index}`,
              codec: (s.Codec ?? "").toLowerCase(),
              external: Boolean(s.IsExternal),
              isDefault: Boolean(s.IsDefault),
              textBased: s.IsTextSubtitleStream ?? TEXT_CODECS.has((s.Codec ?? "").toLowerCase()),
            }))
            // Japanische Spuren zuerst
            .sort((a, b) => Number(isJapanese(b.language ?? undefined)) - Number(isJapanese(a.language ?? undefined))),
        };
      });
    },

    async subtitle(session, itemId, mediaSourceId, track) {
      if (!track.textBased) throw new JellyfinError("Bild-Untertitel (z. B. PGS) können nicht gelesen werden");
      // ASS bleibt ASS (Schilder und Liedtexte lassen sich so erkennen), alles andere als SRT
      const format = track.codec === "ass" || track.codec === "ssa" ? "ass" : "srt";
      const path = `/Videos/${encodeURIComponent(itemId)}/${encodeURIComponent(mediaSourceId)}/Subtitles/${track.index}/Stream.${format}`;
      const response = await call(session, path, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new JellyfinError(`Untertitel konnten nicht geladen werden (${response.status})`);
      return response.text();
    },

    fetchRaw(session, path, init) {
      return call(session, path, init);
    },

    /** Meldet einen Nutzer an. `null` bei falschen Zugangsdaten. */
    async authenticate(username, password) {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/Users/AuthenticateByName`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: authorizationHeader(deviceId),
          },
          body: JSON.stringify({ Username: username, Pw: password }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw new JellyfinError(`Jellyfin nicht erreichbar: ${(error as Error).message}`);
      }

      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new JellyfinError(`Jellyfin antwortet mit ${response.status}`);

      const body = (await response.json()) as {
        User?: { Id?: string; Name?: string };
        AccessToken?: string;
      };
      if (!body.User?.Id || !body.AccessToken) throw new JellyfinError("Unerwartete Antwort von Jellyfin");

      return { userId: body.User.Id, userName: body.User.Name ?? username, accessToken: body.AccessToken };
    },
  };
}
