import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";

import type { Db } from "../db/index.js";
import { ImportConflictError, importSubtitles, NoJapaneseTextError, replaceSubtitles } from "../import/import-subtitles.js";
import { JellyfinError, type JellyfinClient, type JellyfinSession } from "../jellyfin/client.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { SubtitleProviderError, type SubtitleProvider, type SubtitleQuery } from "../subtitle-providers/provider.js";
import { getMediaUnit, linkMediaUnitToJellyfin, setJellyfinArtwork, unitsByJellyfinItem } from "../media/media.js";

export interface JellyfinRouteDeps {
  db: Db;
  tokenizer: Tokenizer;
  readonly dictionary: Dictionary | null;
  /** Bei jeder Anfrage neu lesen, der Admin kann den Server ändern */
  readonly jellyfin: JellyfinClient | null;
  /** Gemeinsames Jellyfin-Konto aller Nutzer */
  readonly jellyfinSession: JellyfinSession | null;
  /** Eingerichtete Untertitelquellen */
  readonly subtitleProviders: SubtitleProvider[];
  /** Hook für Routen, die die gemeinsame Bibliothek ändern */
  requireAdmin: onRequestAsyncHookHandler;
}

/** Jellyfin-IDs sind 32 Hex-Zeichen (mit oder ohne Bindestriche). */
const ITEM_ID = /^[0-9a-f-]{32,36}$/i;

/** IDs aus Jellyfins Untertitelsuche: Anbieter als MD5, dann dessen eigene ID. */
const REMOTE_SUBTITLE_ID = /^[0-9a-f]{32}_.{1,400}$/i;

/** Quellen der Untertitelsuche, die letzten beiden heißen wie ihr SubtitleProvider */
const SUBTITLE_SOURCES = ["jellyfin", "opensubtitles", "jimaku"];

/** Hiragana oder Katakana: kommt in jedem japanischen Untertitel vor. */
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Pfade unterhalb von /Videos/{id}/, die der Video-Proxy weiterreicht:
 * HLS-Playlists und Segmente. Alles andere wird abgelehnt.
 */
const VIDEO_PATH = /^(master\.m3u8|main\.m3u8|hls1\/[\w-]+\/[\w-]+\.(ts|mp4|m4s))$/;

/** Höchstens so viel Datenrate für Szenen (Bit/s). */
const MAX_STREAMING_BITRATE = 8_000_000;

export async function registerJellyfinRoutes(app: FastifyInstance, deps: JellyfinRouteDeps) {
  const { db, tokenizer, requireAdmin } = deps;

  /** Der gemeinsame Jellyfin-Zugang oder eine passende Fehlermeldung. */
  function session(reply: FastifyReply): { client: JellyfinClient; session: JellyfinSession } | null {
    const { jellyfin, jellyfinSession } = deps;
    if (!jellyfin) {
      reply.code(404).send({ error: "No Jellyfin server configured" });
      return null;
    }
    if (!jellyfinSession) {
      reply.code(403).send({ error: "An admin has to sign in to Jellyfin first (“Server settings” → “Connections”)" });
      return null;
    }
    return { client: jellyfin, session: jellyfinSession };
  }

  /**
   * Das gemeinsame Konto sieht vielleicht mehr, als in Watchabulary gezeigt werden soll. Deshalb bekommen
   * Nutzer ohne Admin-Rechte nur Videos, die importiert sind.
   */
  async function mayWatch(request: FastifyRequest<{ Params: { itemId?: string; id?: string } }>, reply: FastifyReply) {
    const itemId = request.params.itemId ?? request.params.id ?? "";
    if (request.isAdmin || (await unitsByJellyfinItem(db, [itemId])).size > 0) return true;
    reply.code(404).send({ error: "This video is not part of the library" });
    return false;
  }

  const validId = (id: string, reply: FastifyReply) => {
    if (ITEM_ID.test(id)) return true;
    reply.code(400).send({ error: "Invalid Jellyfin ID" });
    return false;
  };

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof NoJapaneseTextError) return reply.code(422).send({ error: error.message });
    if (error instanceof JellyfinError || error instanceof SubtitleProviderError) return reply.code(502).send({ error: error.message });
    return reply.send(error);
  });

  app.get<{ Querystring: { search?: string } }>("/api/jellyfin/library", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf) return reply;
    return jf.client.searchLibrary(jf.session, request.query.search ?? "");
  });

  app.get<{ Params: { id: string } }>("/api/jellyfin/series/:id/episodes", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    const episodes = await jf.client.episodes(jf.session, request.params.id);
    const imported = await unitsByJellyfinItem(db, episodes.map((e) => e.id));
    return episodes.map((episode) => ({ ...episode, mediaUnitId: imported.get(episode.id) ?? null }));
  });

  app.get<{ Params: { id: string } }>("/api/jellyfin/items/:id/sources", async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply) || !(await mayWatch(request, reply))) return reply;
    return jf.client.mediaSources(jf.session, request.params.id);
  });

  /** Japanische Untertitel in einer Quelle suchen, für Folgen ohne eigene Spur. */
  app.get<{ Params: { id: string }; Querystring: { source?: string } }>(
    "/api/jellyfin/items/:id/subtitle-search",
    { onRequest: requireAdmin },
    async (request, reply) => {
      const jf = session(reply);
      if (!jf || !validId(request.params.id, reply)) return reply;
      const itemId = request.params.id;
      const source = request.query.source ?? "jellyfin";
      if (!SUBTITLE_SOURCES.includes(source)) return reply.code(400).send({ error: "Unknown subtitle source" });

      if (source === "jellyfin") {
        const results = await jf.client.searchSubtitles(jf.session, itemId);
        // Fehler eines Plugins meldet Jellyfin nicht, es kommt nur eine leere Liste.
        // Dann hilft zu wissen, welche Plugins überhaupt eingerichtet sind.
        const providers = results.length > 0 ? null : await jf.client.subtitleProviders(jf.session);
        return { results, providers, configured: true };
      }

      const provider = deps.subtitleProviders.find((p) => p.name.toLowerCase() === source);
      if (!provider) return { results: [], providers: null, configured: false };

      const query = async (): Promise<SubtitleQuery | null> => {
        const item = await jf.client.item(jf.session, itemId);
        if (!item) return null;
        const isEpisode = item.type === "Episode";
        const work = isEpisode ? item.seriesId && (await jf.client.item(jf.session, item.seriesId)) : item;
        return {
          type: isEpisode ? "episode" : "movie",
          title: (isEpisode ? item.seriesName : item.name) ?? "",
          originalTitle: (work && work.originalTitle) || null,
          imdbId: (work && work.imdbId) || null,
          tmdbId: (work && work.tmdbId) || null,
          anilistId: (work && work.anilistId) || null,
          year: isEpisode ? null : item.year,
          season: item.season,
          episode: item.episode,
        };
      };

      const wanted = await query();
      return { results: wanted ? await provider.search(wanted) : [], providers: null, configured: true };
    },
  );

  /** Bild einer Serie, Staffel oder Folge: Primary (Poster/Standbild) oder Backdrop (Hintergrund). */
  app.get<{ Params: { id: string }; Querystring: { type?: string } }>("/api/jellyfin/items/:id/image", async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    const type = request.query.type === "Backdrop" ? "Backdrop" : "Primary";
    const size = type === "Backdrop" ? "maxWidth=1280" : "maxHeight=480";
    const response = await jf.client.fetchRaw(jf.session, `/Items/${request.params.id}/Images/${type}?${size}&quality=85`);
    if (!response.ok || !response.body) return reply.code(404).send({ error: "No image" });
    reply.header("content-type", response.headers.get("content-type") ?? "image/jpeg");
    reply.header("cache-control", "private, max-age=86400");
    return reply.send(Readable.fromWeb(response.body as WebReadableStream));
  });

  /**
   * Importiert die Untertitel einer Folge oder eines Films direkt aus Jellyfin
   * (eingebettet in der MKV, als externe Datei oder mit remoteSubtitleId aus
   * der Untertitelsuche) und verknüpft die Episode mit dem Video.
   */
  app.post<{
    Body: { itemId?: string; mediaSourceId?: string; subtitleIndex?: number; remoteSubtitleId?: string;
 /** Untertitel dieser Episode austauschen statt neu importieren */
 mediaUnitId?: number; type?: string; replace?: boolean };
  }>("/api/jellyfin/import", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf) return reply;
    const { itemId = "", subtitleIndex, remoteSubtitleId, mediaUnitId, type = "anime", replace = false } = request.body ?? {};
    if (!validId(itemId, reply)) return reply;
    // Andere Untertitel für eine schon importierte Episode
    const unit = mediaUnitId === undefined ? null : (await getMediaUnit(db, Number(mediaUnitId)));
    if (mediaUnitId !== undefined && unit?.jellyfinItemId !== itemId) {
      return reply.code(400).send({ error: "This episode is not linked to that Jellyfin video" });
    }
    const provider = deps.subtitleProviders.find((p) => p.owns(String(remoteSubtitleId)));
    if (remoteSubtitleId !== undefined && !provider && !REMOTE_SUBTITLE_ID.test(String(remoteSubtitleId))) {
      return reply.code(400).send({ error: "Invalid subtitle ID" });
    }

    const item = await jf.client.item(jf.session, itemId);
    if (!item || !["Episode", "Movie"].includes(item.type)) {
      return reply.code(404).send({ error: "Episode or movie not found" });
    }
    const sources = await jf.client.mediaSources(jf.session, itemId);
    const source = sources.find((s) => s.id === request.body?.mediaSourceId) ?? sources[0];
    if (!source) return reply.code(400).send({ error: "This episode has no video file in Jellyfin" });

    let content: string;
    if (remoteSubtitleId !== undefined) {
      content = provider
        ? await provider.download(remoteSubtitleId)
        : await jf.client.remoteSubtitle(jf.session, remoteSubtitleId);
    } else {
      const track = source.subtitles.find((t) => t.index === subtitleIndex) ?? source.subtitles.find((t) => t.textBased);
      if (!track) return reply.code(400).send({ error: "This episode has no readable subtitle track" });
      if (!track.textBased) {
        return reply.code(400).send({ error: "Image subtitles (e.g. PGS) cannot be read as text" });
      }
      content = await jf.client.subtitle(jf.session, itemId, source.id, track);
    }
    // Sprachangaben fehlen oder stimmen nicht immer, in Dateien wie im Netz
    if (!KANA.test(content)) return reply.code(422).send({ error: "These subtitles contain no Japanese text" });
    if (unit) {
      const result = await replaceSubtitles(db, tokenizer, deps.dictionary, unit.id, content);
      return result ?? reply.code(404).send({ error: "Episode not found" });
    }
    const isMovie = item.type === "Movie";

    try {
      const result = await importSubtitles(db, tokenizer, deps.dictionary, {
        content,
        media: { title: isMovie ? item.name : item.seriesName || item.name, type: isMovie ? "movie" : type },
        unit: {
          type: isMovie ? "movie" : "episode",
          season: isMovie ? null : item.season,
          number: isMovie ? null : item.episode,
          title: isMovie ? null : item.name,
        },
        replace,
      });
      await linkMediaUnitToJellyfin(db, result.mediaUnitId, item.id, source.id);
      await setJellyfinArtwork(db, result.mediaUnitId, {
        mediaItemId: isMovie ? item.id : item.seriesId,
        seasonId: isMovie ? null : item.seasonId,
      });
      return reply.code(201).send(result);
    } catch (error) {
      if (error instanceof ImportConflictError) {
        return reply.code(409).send({ error: error.message, mediaUnitId: error.mediaUnitId });
      }
      throw error;
    }
  });

  /** Bestehende Episode nachträglich mit einem Jellyfin-Video verknüpfen (oder lösen). */
  app.put<{ Params: { id: string }; Body: { itemId?: string | null; mediaSourceId?: string | null } }>(
    "/api/media-units/:id/jellyfin",
    { onRequest: requireAdmin },
    async (request, reply) => {
      const unitId = Number(request.params.id);
      if (!Number.isInteger(unitId) || !(await getMediaUnit(db, unitId))) {
        return reply.code(404).send({ error: "Episode not found" });
      }
      const itemId = request.body?.itemId ?? null;
      if (itemId !== null && !validId(itemId, reply)) return reply;
      await linkMediaUnitToJellyfin(db, unitId, itemId, itemId ? (request.body?.mediaSourceId ?? null) : null);
      return await getMediaUnit(db, unitId);
    },
  );

  /**
   * Video-Proxy: reicht HLS-Playlists und -Segmente von Jellyfin durch.
   * Das Jellyfin-Token bleibt dabei auf dem Server (Header statt URL).
   */
  app.get<{ Params: { itemId: string; "*": string }; Querystring: Record<string, string> }>(
    "/api/jellyfin/videos/:itemId/*",
    async (request, reply) => {
      const jf = session(reply);
      if (!jf || !validId(request.params.itemId, reply) || !(await mayWatch(request, reply))) return reply;
      const rest = request.params["*"];
      if (!VIDEO_PATH.test(rest)) return reply.code(400).send({ error: "Invalid path" });

      const query = new URLSearchParams(request.query);
      query.delete("api_key");
      query.delete("ApiKey");
      if (rest === "master.m3u8") {
        // Einstellungen für die Wiedergabe im Browser legt der Server fest
        const audio = query.get("audioStreamIndex");
        const mediaSourceId = query.get("mediaSourceId") ?? request.params.itemId;
        const playSessionId = query.get("playSessionId") ?? "";
        for (const key of [...query.keys()]) query.delete(key);
        query.set("MediaSourceId", mediaSourceId);
        query.set("DeviceId", `watchabulary-${request.userId}`);
        query.set("PlaySessionId", ITEM_ID.test(playSessionId) ? playSessionId : randomUUID().replaceAll("-", ""));
        query.set("VideoCodec", "h264");
        query.set("AudioCodec", "aac");
        query.set("TranscodingMaxAudioChannels", "2");
        query.set("SegmentContainer", "ts");
        query.set("MaxStreamingBitrate", String(MAX_STREAMING_BITRATE));
        query.set("BreakOnNonKeyFrames", "true");
        query.set("SubtitleMethod", "Drop");
        if (audio && /^\d+$/.test(audio)) query.set("AudioStreamIndex", audio);
      }

      const response = await jf.client.fetchRaw(jf.session, `/Videos/${request.params.itemId}/${rest}?${query}`);
      // 401 hieße für den Browser, dass man in Watchabulary nicht mehr angemeldet ist
      reply.code(response.status === 401 ? 403 : response.status);
      for (const header of ["content-type", "content-length", "cache-control"]) {
        const value = response.headers.get(header);
        if (value) reply.header(header, value);
      }
      if (!response.body) return reply.send();
      return reply.send(Readable.fromWeb(response.body as WebReadableStream));
    },
  );

  /** Wiedergabe beendet: Jellyfin hört auf umzuwandeln. Sonst liefe das beim Lernen für mehrere Folgen gleichzeitig. */
  app.delete<{ Params: { id: string } }>("/api/jellyfin/playback/:id", async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    const query = new URLSearchParams({ deviceId: `watchabulary-${request.userId}`, playSessionId: request.params.id });
    const response = await jf.client.fetchRaw(jf.session, `/Videos/ActiveEncodings?${query}`, { method: "DELETE" });
    await response.body?.cancel();
    return reply.code(204).send();
  });
}
