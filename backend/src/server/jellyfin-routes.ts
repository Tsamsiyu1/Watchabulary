import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";

import type { Db } from "../db/index.js";
import { ImportConflictError, importSubtitles } from "../import/import-subtitles.js";
import { JellyfinError, type JellyfinClient, type JellyfinSession } from "../jellyfin/client.js";
import { getJellyfinSession } from "../jellyfin/session.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { getMediaUnit, linkMediaUnitToJellyfin, setJellyfinArtwork, unitsByJellyfinItem } from "../media/media.js";

export interface JellyfinRouteDeps {
  db: Db;
  tokenizer: Tokenizer;
  dictionary: Dictionary | null;
  /** Bei jeder Anfrage neu lesen, der Admin kann den Server ändern */
  readonly jellyfin: JellyfinClient | null;
  /** Hook für Routen, die die gemeinsame Bibliothek ändern */
  requireAdmin: onRequestAsyncHookHandler;
}

/** Jellyfin-IDs sind 32 Hex-Zeichen (mit oder ohne Bindestriche). */
const ITEM_ID = /^[0-9a-f-]{32,36}$/i;

/**
 * Pfade unterhalb von /Videos/{id}/, die der Video-Proxy weiterreicht:
 * HLS-Playlists und Segmente. Alles andere wird abgelehnt.
 */
const VIDEO_PATH = /^(master\.m3u8|main\.m3u8|hls1\/[\w-]+\/[\w-]+\.(ts|mp4|m4s))$/;

/** Höchstens so viel Datenrate für Szenen (Bit/s). */
const MAX_STREAMING_BITRATE = 8_000_000;

export async function registerJellyfinRoutes(app: FastifyInstance, deps: JellyfinRouteDeps) {
  const { db, tokenizer, dictionary, requireAdmin } = deps;

  /** Jellyfin-Zugang des angemeldeten Nutzers oder eine passende Fehlermeldung. */
  function session(request: FastifyRequest, reply: FastifyReply): { client: JellyfinClient; session: JellyfinSession } | null {
    const { jellyfin } = deps;
    if (!jellyfin) {
      reply.code(404).send({ error: "No Jellyfin server configured" });
      return null;
    }
    const jfSession = getJellyfinSession(db, request.userId);
    if (!jfSession) {
      reply.code(403).send({ error: "Link your account to Jellyfin first (under “Account”)" });
      return null;
    }
    return { client: jellyfin, session: jfSession };
  }

  const validId = (id: string, reply: FastifyReply) => {
    if (ITEM_ID.test(id)) return true;
    reply.code(400).send({ error: "Invalid Jellyfin ID" });
    return false;
  };

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof JellyfinError) return reply.code(502).send({ error: error.message });
    return reply.send(error);
  });

  app.get<{ Querystring: { search?: string } }>("/api/jellyfin/library", async (request, reply) => {
    const jf = session(request, reply);
    if (!jf) return reply;
    return jf.client.searchLibrary(jf.session, request.query.search ?? "");
  });

  app.get<{ Params: { id: string } }>("/api/jellyfin/series/:id/episodes", async (request, reply) => {
    const jf = session(request, reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    const episodes = await jf.client.episodes(jf.session, request.params.id);
    const imported = unitsByJellyfinItem(db, episodes.map((e) => e.id));
    return episodes.map((episode) => ({ ...episode, mediaUnitId: imported.get(episode.id) ?? null }));
  });

  app.get<{ Params: { id: string } }>("/api/jellyfin/items/:id/sources", async (request, reply) => {
    const jf = session(request, reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    return jf.client.mediaSources(jf.session, request.params.id);
  });

  /** Bild einer Serie, Staffel oder Folge: Primary (Poster/Standbild) oder Backdrop (Hintergrund). */
  app.get<{ Params: { id: string }; Querystring: { type?: string } }>("/api/jellyfin/items/:id/image", async (request, reply) => {
    const jf = session(request, reply);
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
   * (eingebettet in der MKV oder als externe Datei) und verknüpft die Episode
   * mit dem Video.
   */
  app.post<{
    Body: { itemId?: string; mediaSourceId?: string; subtitleIndex?: number; type?: string; replace?: boolean };
  }>("/api/jellyfin/import", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(request, reply);
    if (!jf) return reply;
    const { itemId = "", subtitleIndex, type = "anime", replace = false } = request.body ?? {};
    if (!validId(itemId, reply)) return reply;

    const item = await jf.client.item(jf.session, itemId);
    if (!item || !["Episode", "Movie"].includes(item.type)) {
      return reply.code(404).send({ error: "Episode or movie not found" });
    }
    const sources = await jf.client.mediaSources(jf.session, itemId);
    const source = sources.find((s) => s.id === request.body?.mediaSourceId) ?? sources[0];
    const track = source?.subtitles.find((t) => t.index === subtitleIndex) ?? source?.subtitles.find((t) => t.textBased);
    if (!source || !track) return reply.code(400).send({ error: "This episode has no readable subtitle track" });
    if (!track.textBased) {
      return reply.code(400).send({ error: "Image subtitles (e.g. PGS) cannot be read as text" });
    }

    const content = await jf.client.subtitle(jf.session, itemId, source.id, track);
    const isMovie = item.type === "Movie";

    try {
      const result = await importSubtitles(db, tokenizer, dictionary, {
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
      linkMediaUnitToJellyfin(db, result.mediaUnitId, item.id, source.id);
      setJellyfinArtwork(db, result.mediaUnitId, {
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
      if (!Number.isInteger(unitId) || !getMediaUnit(db, unitId)) {
        return reply.code(404).send({ error: "Episode not found" });
      }
      const itemId = request.body?.itemId ?? null;
      if (itemId !== null && !validId(itemId, reply)) return reply;
      linkMediaUnitToJellyfin(db, unitId, itemId, itemId ? (request.body?.mediaSourceId ?? null) : null);
      return getMediaUnit(db, unitId);
    },
  );

  /**
   * Video-Proxy: reicht HLS-Playlists und -Segmente von Jellyfin durch.
   * Das Jellyfin-Token bleibt dabei auf dem Server (Header statt URL).
   */
  app.get<{ Params: { itemId: string; "*": string }; Querystring: Record<string, string> }>(
    "/api/jellyfin/videos/:itemId/*",
    async (request, reply) => {
      const jf = session(request, reply);
      if (!jf || !validId(request.params.itemId, reply)) return reply;
      const rest = request.params["*"];
      if (!VIDEO_PATH.test(rest)) return reply.code(400).send({ error: "Invalid path" });

      const query = new URLSearchParams(request.query);
      query.delete("api_key");
      query.delete("ApiKey");
      if (rest === "master.m3u8") {
        // Einstellungen für die Wiedergabe im Browser legt der Server fest
        const audio = query.get("audioStreamIndex");
        const mediaSourceId = query.get("mediaSourceId") ?? request.params.itemId;
        for (const key of [...query.keys()]) query.delete(key);
        query.set("MediaSourceId", mediaSourceId);
        query.set("DeviceId", `watchabulary-${request.userId}`);
        query.set("PlaySessionId", randomUUID().replaceAll("-", ""));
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
      reply.code(response.status);
      for (const header of ["content-type", "content-length", "cache-control"]) {
        const value = response.headers.get(header);
        if (value) reply.header(header, value);
      }
      if (!response.body) return reply.send();
      return reply.send(Readable.fromWeb(response.body as WebReadableStream));
    },
  );
}
