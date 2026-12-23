import type { LearningLanguage } from "../languages.js";
import { decodeSubtitleFile } from "../lib/subtitles/decode.js";

/**
 * Minimaler Jellyfin-Client. Wird erweitert, sobald Bibliothek,
 * Untertitel und Player dazukommen.
 */
export interface JellyfinAuthResult {
  userId: string;
  userName: string;
  accessToken: string;
}

/** Gemeinsamer Zugang zu Jellyfin (server/settings.ts) */
export interface JellyfinSession {
  /** null bei einem API-Schlüssel, der gehört zu keinem Konto und sieht alle Bibliotheken */
  userId: string | null;
  /** API-Schlüssel oder Token einer Anmeldung */
  accessToken: string;
  /** Gerät, mit dem sich das Konto angemeldet hat, wenn nicht das des Clients */
  deviceId?: string;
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
  /** Nur bei Einzelabfragen gefüllt */
  imdbId: string | null;
  tmdbId: string | null;
  anilistId: string | null;
  originalTitle: string | null;
  /** Altersfreigabe wie "FSK-12" oder "TV-14" */
  officialRating: string | null;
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
  /** In der gesuchten Sprache: true/false laut Sprachangabe, null wenn die Sprache nicht angegeben ist */
  inLanguage: boolean | null;
}

export interface JellyfinMediaSource {
  id: string;
  name: string;
  subtitles: JellyfinSubtitleTrack[];
  /** Index der Tonspur in der gesuchten Sprache, falls vorhanden */
  audioIndex: number | null;
}

/** Im Netz gefundener Untertitel (Jellyfin-Plugin, Jimaku oder OpenSubtitles). */
export interface RemoteSubtitle {
  id: string;
  name: string;
  /** Serie oder Film, zu dem der Untertitel laut Anbieter gehört */
  title: string | null;
  provider: string;
  downloads: number | null;
  /** Passt laut Prüfsumme genau zur Videodatei (dann stimmt auch das Timing) */
  hashMatch: boolean;
  hearingImpaired: boolean;
  /** Nur einzelne Stellen übersetzt, nicht die ganze Folge */
  forced: boolean;
  machineTranslated: boolean;
}

export interface JellyfinClient {
  /** Basis-URL des Servers, z. B. https://jellyfin.example.org */
  readonly url: string;
  /** Mit eigener Geräte-ID: Jellyfin beendet ältere Anmeldungen desselben Kontos am selben Gerät */
  authenticate(username: string, password: string, deviceId?: string): Promise<JellyfinAuthResult | null>;
  /** Serien und Filme suchen (leere Suche: zuletzt hinzugefügte) */
  searchLibrary(session: JellyfinSession, search: string): Promise<JellyfinItem[]>;
  episodes(session: JellyfinSession, seriesId: string): Promise<JellyfinItem[]>;
  item(session: JellyfinSession, itemId: string): Promise<JellyfinItem | null>;
  /** Videodateien mit ihren Spuren, die in `language` zuerst */
  mediaSources(session: JellyfinSession, itemId: string, language: LearningLanguage): Promise<JellyfinMediaSource[]>;
  /** Untertitelspur als Text (ASS oder SRT), Jellyfin extrahiert sie bei Bedarf aus der MKV */
  subtitle(session: JellyfinSession, itemId: string, mediaSourceId: string, track: JellyfinSubtitleTrack): Promise<string>;
  /** Untertitel in dieser Sprache über die Plugins von Jellyfin im Netz suchen */
  searchSubtitles(session: JellyfinSession, itemId: string, language: LearningLanguage): Promise<RemoteSubtitle[]>;
  /** Namen der Untertitel-Plugins, null wenn das Konto sie nicht abfragen darf */
  subtitleProviders(session: JellyfinSession): Promise<string[] | null>;
  /** Gefundenen Untertitel laden. In der Jellyfin-Mediathek wird nichts gespeichert. */
  remoteSubtitle(session: JellyfinSession, subtitleId: string, language: LearningLanguage): Promise<string>;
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

export class JellyfinError extends Error {
  constructor(
    message: string,
    /** HTTP-Status der Antwort, falls es eine gab */
    readonly status?: number,
  ) {
    super(message);
  }
}

const rejected = (session: JellyfinSession) =>
  new JellyfinError(
    session.userId === null
      ? "Jellyfin rejected the API key. An admin has to enter a new one under “Server settings” → “Connections” → “Media”."
      : "The Jellyfin sign-in has expired. An admin has to enter an API key under “Server settings” → “Connections” → “Media”.",
    401,
  );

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
  ProviderIds?: Record<string, string>;
  OriginalTitle?: string;
  OfficialRating?: string;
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
  imdbId: raw.ProviderIds?.Imdb || null,
  tmdbId: raw.ProviderIds?.Tmdb || null,
  anilistId: raw.ProviderIds?.AniList || null,
  originalTitle: raw.OriginalTitle || null,
  officialRating: raw.OfficialRating || null,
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

interface RawRemoteSubtitle {
  Id: string;
  Name?: string;
  ProviderName?: string;
  DownloadCount?: number;
  IsHashMatch?: boolean;
  HearingImpaired?: boolean;
  Forced?: boolean;
  AiTranslated?: boolean;
  MachineTranslated?: boolean;
}

/** Wie Spuren gekennzeichnet sind: "jpn", "ja", aber auch "ja-JP", und Bezeichnungen im Titel */
const TRACK_LANGUAGES: Record<LearningLanguage, { code: RegExp; title: RegExp; search: string }> = {
  ja: { code: /^(ja|jpn|jp|japanese)([-_]|$)/i, title: /japan|日本語/i, search: "jpn" },
  en: { code: /^(en|eng|english)([-_]|$)/i, title: /english|englisch/i, search: "eng" },
};

/** Fehlt die Sprache, steht sie manchmal im Titel der Spur. */
function isTrackIn(language: LearningLanguage, stream: RawStream): boolean | null {
  if (stream.Language && !/^(und|unknown)$/i.test(stream.Language)) return TRACK_LANGUAGES[language].code.test(stream.Language);
  return TRACK_LANGUAGES[language].title.test(`${stream.Title ?? ""} ${stream.DisplayTitle ?? ""}`) ? true : null;
}

/** Fehler der Untertitelsuche, die der Nutzer selbst beheben kann. */
function checkSubtitleAccess(session: JellyfinSession, response: Response) {
  if (response.status === 401) throw rejected(session);
  if (response.status === 403) {
    throw new JellyfinError("The Jellyfin account may not search subtitles. Allow subtitle management for it in Jellyfin.", response.status);
  }
}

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
        headers: { ...(init.headers as Record<string, string>), Authorization: authorizationHeader(session.deviceId ?? deviceId, session.accessToken) },
      });
    } catch (error) {
      throw new JellyfinError(`Jellyfin is unreachable: ${(error as Error).message}`);
    }
    return response;
  }

  async function json<T>(session: JellyfinSession, path: string): Promise<T> {
    const response = await call(session, path, { signal: AbortSignal.timeout(15_000) });
    if (response.status === 401) throw rejected(session);
    if (!response.ok) throw new JellyfinError(`Jellyfin responded with ${response.status}`, response.status);
    return (await response.json()) as T;
  }

  const query = (params: Record<string, string | number | boolean | null | undefined>) =>
    new URLSearchParams(
      Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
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
      // Ohne die Platzhalter, die Jellyfin für noch fehlende Folgen anzeigen kann
      const params = query({ userId: session.userId, Fields: "ProductionYear", isMissing: false });
      const body = await json<{ Items?: RawItem[] }>(session, `/Shows/${encodeURIComponent(seriesId)}/Episodes?${params}`);
      return (body.Items ?? []).map(toItem);
    },

    async item(session, itemId) {
      // Nicht /Items/{id}: Das verlangt ein Konto und geht mit einem API-Schlüssel nicht
      const params = query({ userId: session.userId, Ids: itemId, Fields: "ProviderIds,OriginalTitle" });
      const [raw] = (await json<{ Items?: RawItem[] }>(session, `/Items?${params}`)).Items ?? [];
      return raw ? toItem(raw) : null;
    },

    async mediaSources(session, itemId, language) {
      const body = await json<{ MediaSources?: { Id: string; Name?: string; MediaStreams?: RawStream[] }[] }>(
        session,
        `/Items/${encodeURIComponent(itemId)}/PlaybackInfo?${query({ userId: session.userId })}`,
      );
      return (body.MediaSources ?? []).map((source) => {
        const streams = source.MediaStreams ?? [];
        const audio = streams.find((s) => s.Type === "Audio" && TRACK_LANGUAGES[language].code.test(s.Language ?? ""));
        return {
          id: source.Id,
          name: source.Name ?? "",
          audioIndex: audio ? audio.Index : null,
          subtitles: streams
            .filter((s) => s.Type === "Subtitle")
            .map((s) => ({
              index: s.Index,
              language: s.Language ?? null,
              title: s.DisplayTitle ?? s.Title ?? `Track ${s.Index}`,
              codec: (s.Codec ?? "").toLowerCase(),
              external: Boolean(s.IsExternal),
              isDefault: Boolean(s.IsDefault),
              textBased: s.IsTextSubtitleStream ?? TEXT_CODECS.has((s.Codec ?? "").toLowerCase()),
              inLanguage: isTrackIn(language, s),
            }))
            // Spuren in der gesuchten Sprache zuerst
            .sort((a, b) => Number(b.inLanguage === true) - Number(a.inLanguage === true)),
        };
      });
    },

    async subtitle(session, itemId, mediaSourceId, track) {
      if (!track.textBased) throw new JellyfinError("Image subtitles (e.g. PGS) cannot be read");
      // ASS bleibt ASS (Schilder und Liedtexte lassen sich so erkennen), alles andere als SRT
      const format = track.codec === "ass" || track.codec === "ssa" ? "ass" : "srt";
      const path = `/Videos/${encodeURIComponent(itemId)}/${encodeURIComponent(mediaSourceId)}/Subtitles/${track.index}/Stream.${format}`;
      const response = await call(session, path, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new JellyfinError(`Subtitles could not be loaded (${response.status})`, response.status);
      return response.text();
    },

    async searchSubtitles(session, itemId, language) {
      const path = `/Items/${encodeURIComponent(itemId)}/RemoteSearch/Subtitles/${TRACK_LANGUAGES[language].search}`;
      const response = await call(session, path, { signal: AbortSignal.timeout(60_000) });
      checkSubtitleAccess(session, response);
      if (!response.ok) throw new JellyfinError(`Subtitle search failed (${response.status})`, response.status);
      const found = ((await response.json()) as RawRemoteSubtitle[]).map((raw) => ({
        id: raw.Id,
        name: raw.Name || "Untitled",
        title: null,
        provider: raw.ProviderName ?? "",
        downloads: raw.DownloadCount ?? null,
        hashMatch: raw.IsHashMatch ?? false,
        hearingImpaired: raw.HearingImpaired ?? false,
        forced: raw.Forced ?? false,
        machineTranslated: Boolean(raw.AiTranslated || raw.MachineTranslated),
      }));
      // Reihenfolge des Plugins behalten, nur Unbrauchbareres ans Ende
      const penalty = (s: RemoteSubtitle) => Number(s.forced) + Number(s.machineTranslated);
      return found.sort((a, b) => penalty(a) - penalty(b));
    },

    async subtitleProviders(session) {
      // Nur für Jellyfin-Admins und nur eine Zusatzinfo, deshalb kein Fehler
      try {
        const body = await json<{ SubtitleFetchers?: { Name: string }[] }>(
          session,
          "/Libraries/AvailableOptions?libraryContentType=tvshows",
        );
        return (body.SubtitleFetchers ?? []).map((fetcher) => fetcher.Name);
      } catch {
        return null;
      }
    },

    async remoteSubtitle(session, subtitleId, language) {
      const path = `/Providers/Subtitles/Subtitles/${encodeURIComponent(subtitleId)}`;
      const response = await call(session, path, { signal: AbortSignal.timeout(60_000) });
      checkSubtitleAccess(session, response);
      if (!response.ok) {
        throw new JellyfinError(
          `Jellyfin could not download these subtitles (${response.status}). The daily limit of the subtitle provider may be reached.`,
          response.status,
        );
      }
      return decodeSubtitleFile(new Uint8Array(await response.arrayBuffer()), language);
    },

    fetchRaw(session, path, init) {
      return call(session, path, init);
    },

    /** Meldet einen Nutzer an. `null` bei falschen Zugangsdaten. */
    async authenticate(username, password, loginDeviceId = deviceId) {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/Users/AuthenticateByName`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: authorizationHeader(loginDeviceId),
          },
          body: JSON.stringify({ Username: username, Pw: password }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw new JellyfinError(`Jellyfin is unreachable: ${(error as Error).message}`);
      }

      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new JellyfinError(`Jellyfin responded with ${response.status}`);

      const body = (await response.json()) as {
        User?: { Id?: string; Name?: string };
        AccessToken?: string;
      };
      if (!body.User?.Id || !body.AccessToken) throw new JellyfinError("Unexpected response from Jellyfin");

      return { userId: body.User.Id, userName: body.User.Name ?? username, accessToken: body.AccessToken };
    },
  };
}
