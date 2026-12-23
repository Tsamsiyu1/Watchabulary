import { and, eq } from "drizzle-orm";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from "fastify";

import type { Db } from "../db/index.js";
import { media, mediaUnits, subtitles } from "../db/schema.js";
import { ImportConflictError, importSubtitles, replaceSubtitles, WrongLanguageError } from "../import/import-subtitles.js";
import { JellyfinError, type JellyfinClient, type JellyfinSession } from "../jellyfin/client.js";
import { createScenePlaybacks, cutScene, lowerQuality, newPlaybackId, qualityQuery, videoQualities, type SceneSettings, type ScenePlayback, type VideoQuality } from "../jellyfin/scene.js";
import { toLearningLanguage, type LearningLanguage } from "../languages.js";
import type { ImportWith } from "../lib/language-tools.js";
import { isWrittenIn } from "../lib/text-language.js";
import { SubtitleProviderError, type SubtitleProvider, type SubtitleQuery } from "../subtitle-providers/provider.js";
import { isVisible } from "../users/access.js";
import { getLearningLanguage } from "../users/settings.js";
import { getMediaUnit, isLibraryImage, linkMediaUnitToJellyfin, setJellyfinArtwork, unitsByJellyfinItem } from "../media/media.js";

export interface JellyfinRouteDeps {
  db: Db;
  importWith: ImportWith;
  /** Bei jeder Anfrage neu lesen, der Admin kann den Server ändern */
  readonly jellyfin: JellyfinClient | null;
  /** Gemeinsamer Jellyfin-Zugang aller Nutzer */
  readonly jellyfinSession: JellyfinSession | null;
  /** Eingerichtete Untertitelquellen */
  readonly subtitleProviders: SubtitleProvider[];
  /** Bildqualität, Vor- und Nachlauf der Szenen */
  readonly sceneSettings: SceneSettings;
  /** Ganze Folgen und Filme auch für Nutzer ohne Admin-Rechte */
  readonly watchForEveryone: boolean;
  /** Altersfreigabe eines gerade importierten Titels holen, scheitert nie */
  rateNewTitle: (mediaId: number) => Promise<void>;
  /** Hook für Routen, die die gemeinsame Bibliothek ändern */
  requireAdmin: onRequestAsyncHookHandler;
}

/** Jellyfin-IDs sind 32 Hex-Zeichen (mit oder ohne Bindestriche). */
const ITEM_ID = /^[0-9a-f-]{32,36}$/i;

/** IDs aus Jellyfins Untertitelsuche: Anbieter als MD5, dann dessen eigene ID. */
const REMOTE_SUBTITLE_ID = /^[0-9a-f]{32}_.{1,400}$/i;

/** Quellen der Untertitelsuche, die letzten beiden heißen wie ihr SubtitleProvider */
const SUBTITLE_SOURCES = ["jellyfin", "opensubtitles", "jimaku"];

/**
 * Pfade unterhalb von /Videos/{id}/, die der Video-Proxy weiterreicht:
 * HLS-Playlists und Segmente. Alles andere wird abgelehnt.
 */
const VIDEO_PATH = /^(master\.m3u8|main\.m3u8|hls1\/[\w-]+\/[\w-]+\.(ts|mp4|m4s))$/;

export async function registerJellyfinRoutes(app: FastifyInstance, deps: JellyfinRouteDeps) {
  const { db, importWith, requireAdmin } = deps;

  /** Der gemeinsame Jellyfin-Zugang oder eine passende Fehlermeldung. */
  function session(reply: FastifyReply): { client: JellyfinClient; session: JellyfinSession } | null {
    const { jellyfin, jellyfinSession } = deps;
    if (!jellyfin) {
      reply.code(404).send({ error: "No Jellyfin server configured" });
      return null;
    }
    if (!jellyfinSession) {
      reply.code(403).send({ error: "An admin has to enter a Jellyfin API key first (“Server settings” → “Connections” → “Media”)" });
      return null;
    }
    return { client: jellyfin, session: jellyfinSession };
  }

  const scenes = createScenePlaybacks();
  /** Tonspur pro Video und Sprache, damit nicht bei jeder Szene nachgefragt wird */
  const audioTracks = new Map<string, number | null>();

  /** Einstellungen für die Umwandlung im Browser, die legt der Server fest */
  function playbackQuery(userId: number, options: { mediaSourceId: string; playSessionId: string; audio: number | null; quality?: VideoQuality }) {
    const query = new URLSearchParams({
      MediaSourceId: options.mediaSourceId,
      DeviceId: `watchabulary-${userId}`,
      PlaySessionId: options.playSessionId,
      VideoCodec: "h264",
      AudioCodec: "aac",
      TranscodingMaxAudioChannels: "2",
      SegmentContainer: "ts",
      ...qualityQuery(options.quality ?? deps.sceneSettings.videoQuality),
      BreakOnNonKeyFrames: "true",
      SubtitleMethod: "Drop",
    });
    if (options.audio !== null) query.set("AudioStreamIndex", String(options.audio));
    return query;
  }

  /**
   * Playlist des ganzen Videos mit der Tonspur in der Lernsprache. null, wenn Jellyfin keine Datei dazu hat. Die ID
   * wird auch die der Wiedergabe.
   */
  async function loadPlaylist(
    jf: { client: JellyfinClient; session: JellyfinSession },
    userId: number,
    id: string,
    video: { itemId: string; mediaSourceId: string | null; language: LearningLanguage; quality?: VideoQuality },
  ): Promise<string | null> {
    const { itemId, mediaSourceId, language } = video;
    const trackKey = `${itemId}:${mediaSourceId ?? ""}:${language}`;
    if (!audioTracks.has(trackKey)) {
      const sources = await jf.client.mediaSources(jf.session, itemId, language);
      const source = sources.find((s) => s.id === mediaSourceId) ?? sources[0];
      if (!source) return null;
      audioTracks.set(trackKey, source.audioIndex);
    }

    const query = playbackQuery(userId, {
      mediaSourceId: mediaSourceId ?? itemId,
      playSessionId: id,
      audio: audioTracks.get(trackKey) ?? null,
      quality: video.quality,
    });
    const load = async (path: string) => {
      const response = await jf.client.fetchRaw(jf.session, `/Videos/${itemId}/${path}`, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new JellyfinError(`Jellyfin could not prepare the video (${response.status})`);
      return await response.text();
    };
    const variant = (await load(`master.m3u8?${query}`)).split(/\r?\n/).find((text) => text && !text.startsWith("#"));
    if (!variant || !/^main\.m3u8(\?|$)/.test(variant)) throw new JellyfinError("Unexpected response from Jellyfin");
    return await load(variant);
  }

  /** Merkt sich einen Ausschnitt für den Nutzer. Danach gibt der Server genau dessen Stücke heraus. */
  function share(id: string, userId: number, playback: ScenePlayback) {
    if (!playback.segments.every((uri) => VIDEO_PATH.test(uri.split("?")[0]))) throw new JellyfinError("Unexpected response from Jellyfin");
    scenes.add(id, userId, playback);
  }

  const mayWatch = (request: FastifyRequest) => request.isAdmin || deps.watchForEveryone;

  /** Antwort von Jellyfin an den Browser weiterreichen */
  function relay(response: Response, reply: FastifyReply, cacheControl?: string) {
    // 401 hieße für den Browser, dass man in Watchabulary nicht mehr angemeldet ist
    reply.code(response.status === 401 ? 403 : response.status);
    for (const header of ["content-type", "content-length", "cache-control"]) {
      const value = response.headers.get(header);
      if (value) reply.header(header, value);
    }
    if (cacheControl && response.ok) reply.header("cache-control", cacheControl);
    if (!response.body) return reply.send();
    return reply.send(Readable.fromWeb(response.body as WebReadableStream));
  }

  const validId = (id: string, reply: FastifyReply) => {
    if (ITEM_ID.test(id)) return true;
    reply.code(400).send({ error: "Invalid Jellyfin ID" });
    return false;
  };

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof WrongLanguageError) return reply.code(422).send({ error: error.message });
    if (error instanceof JellyfinError || error instanceof SubtitleProviderError) return reply.code(502).send({ error: error.message });
    return reply.send(error);
  });

  /** Sprache aus der Anfrage, sonst die Lernsprache des Admins */
  const languageOf = async (userId: number, value: unknown): Promise<LearningLanguage> =>
    toLearningLanguage(value) ?? (await getLearningLanguage(db, userId));

  app.get<{ Querystring: { search?: string } }>("/api/jellyfin/library", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf) return reply;
    return jf.client.searchLibrary(jf.session, request.query.search ?? "");
  });

  app.get<{ Params: { id: string }; Querystring: { language?: string } }>("/api/jellyfin/series/:id/episodes", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    const episodes = await jf.client.episodes(jf.session, request.params.id);
    const imported = await unitsByJellyfinItem(db, episodes.map((e) => e.id), await languageOf(request.userId, request.query.language));
    return episodes.map((episode) => ({ ...episode, mediaUnitId: imported.get(episode.id) ?? null }));
  });

  app.get<{ Params: { id: string }; Querystring: { language?: string } }>("/api/jellyfin/items/:id/sources", { onRequest: requireAdmin }, async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    return jf.client.mediaSources(jf.session, request.params.id, await languageOf(request.userId, request.query.language));
  });

  /** Untertitel in einer Quelle suchen, für Folgen ohne eigene Spur. */
  app.get<{ Params: { id: string }; Querystring: { source?: string; language?: string } }>(
    "/api/jellyfin/items/:id/subtitle-search",
    { onRequest: requireAdmin },
    async (request, reply) => {
      const jf = session(reply);
      if (!jf || !validId(request.params.id, reply)) return reply;
      const itemId = request.params.id;
      const source = request.query.source ?? "jellyfin";
      if (!SUBTITLE_SOURCES.includes(source)) return reply.code(400).send({ error: "Unknown subtitle source" });

      const language = await languageOf(request.userId, request.query.language);
      if (source === "jellyfin") {
        const results = await jf.client.searchSubtitles(jf.session, itemId, language);
        // Fehler eines Plugins meldet Jellyfin nicht, es kommt nur eine leere Liste.
        // Dann hilft zu wissen, welche Plugins überhaupt eingerichtet sind.
        const providers = results.length > 0 ? null : await jf.client.subtitleProviders(jf.session);
        return { results, providers, configured: true };
      }

      const provider = deps.subtitleProviders.find((p) => p.name.toLowerCase() === source);
      if (!provider?.languages.includes(language)) return { results: [], providers: null, configured: false };

      const query = async (): Promise<SubtitleQuery | null> => {
        const item = await jf.client.item(jf.session, itemId);
        if (!item) return null;
        const isEpisode = item.type === "Episode";
        const work = isEpisode ? item.seriesId && (await jf.client.item(jf.session, item.seriesId)) : item;
        return {
          language,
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
    // Der gemeinsame Zugang sieht vielleicht mehr, als in Watchabulary gezeigt werden soll
    if (!request.isAdmin && !(await isLibraryImage(db, request.params.id, request.userId))) return reply.code(404).send({ error: "No image" });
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
 mediaUnitId?: number; type?: string; replace?: boolean; language?: string };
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
    const language = unit?.mediaLanguage ?? (await languageOf(request.userId, request.body?.language));
    const provider = deps.subtitleProviders.find((p) => p.owns(String(remoteSubtitleId)));
    if (remoteSubtitleId !== undefined && !provider && !REMOTE_SUBTITLE_ID.test(String(remoteSubtitleId))) {
      return reply.code(400).send({ error: "Invalid subtitle ID" });
    }

    const item = await jf.client.item(jf.session, itemId);
    if (!item || !["Episode", "Movie"].includes(item.type)) {
      return reply.code(404).send({ error: "Episode or movie not found" });
    }
    const sources = await jf.client.mediaSources(jf.session, itemId, language);
    const source = sources.find((s) => s.id === request.body?.mediaSourceId) ?? sources[0];
    if (!source) return reply.code(400).send({ error: "This episode has no video file in Jellyfin" });

    let content: string;
    if (remoteSubtitleId !== undefined) {
      content = provider
        ? await provider.download(remoteSubtitleId, language)
        : await jf.client.remoteSubtitle(jf.session, remoteSubtitleId, language);
    } else {
      const track = source.subtitles.find((t) => t.index === subtitleIndex) ?? source.subtitles.find((t) => t.textBased);
      if (!track) return reply.code(400).send({ error: "This episode has no readable subtitle track" });
      if (!track.textBased) {
        return reply.code(400).send({ error: "Image subtitles (e.g. PGS) cannot be read as text" });
      }
      content = await jf.client.subtitle(jf.session, itemId, source.id, track);
    }
    // Sprachangaben fehlen oder stimmen nicht immer, in Dateien wie im Netz
    if (!isWrittenIn(language, content.split("\n"))) throw new WrongLanguageError(language);
    if (unit) {
      const result = await importWith(language, ({ tokenizer, dictionary }) => replaceSubtitles(db, tokenizer, dictionary, unit.id, content));
      return result ?? reply.code(404).send({ error: "Episode not found" });
    }
    const isMovie = item.type === "Movie";

    try {
      const result = await importWith(language, ({ tokenizer, dictionary }) => importSubtitles(db, tokenizer, dictionary, {
        content,
        media: { title: isMovie ? item.name : item.seriesName || item.name, type: isMovie ? "movie" : type },
        unit: {
          type: isMovie ? "movie" : "episode",
          season: isMovie ? null : item.season,
          number: isMovie ? null : item.episode,
          title: isMovie ? null : item.name,
        },
        replace,
      }));
      await linkMediaUnitToJellyfin(db, result.mediaUnitId, item.id, source.id);
      await setJellyfinArtwork(db, result.mediaUnitId, {
        mediaItemId: isMovie ? item.id : item.seriesId,
        seasonId: isMovie ? null : item.seasonId,
      });
      await deps.rateNewTitle(result.mediaId);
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
    { onRequest: requireAdmin },
    async (request, reply) => {
      const jf = session(reply);
      if (!jf || !validId(request.params.itemId, reply)) return reply;
      const rest = request.params["*"];
      if (!VIDEO_PATH.test(rest)) return reply.code(400).send({ error: "Invalid path" });

      let query = new URLSearchParams(request.query);
      query.delete("api_key");
      query.delete("ApiKey");
      if (rest === "master.m3u8") {
        const { audioStreamIndex = "", mediaSourceId = request.params.itemId, playSessionId = "" } = request.query;
        query = playbackQuery(request.userId, {
          mediaSourceId,
          playSessionId: ITEM_ID.test(playSessionId) ? playSessionId : newPlaybackId(),
          audio: /^\d+$/.test(audioStreamIndex) ? Number(audioStreamIndex) : null,
        });
      }

      const response = await jf.client.fetchRaw(jf.session, `/Videos/${request.params.itemId}/${rest}?${query}`);
      return relay(response, reply);
    },
  );

  /**
   * Szene zu einer Untertitelzeile vorbereiten. Alle Nutzer dürfen das, bekommen aber nur die Videostücke
   * dieser Szene, nicht die ganze Folge.
   */
  app.post<{ Params: { subtitleId: string } }>("/api/jellyfin/scenes/:subtitleId", async (request, reply) => {
    const jf = session(reply);
    if (!jf) return reply;
    const subtitleId = Number(request.params.subtitleId);
    const line = Number.isInteger(subtitleId)
      ? await db
          .select({
            startTime: subtitles.startTime,
            endTime: subtitles.endTime,
            itemId: mediaUnits.jellyfinItemId,
            mediaSourceId: mediaUnits.jellyfinMediaSourceId,
            language: media.language,
          })
          .from(subtitles)
          .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
          .innerJoin(media, eq(mediaUnits.mediaId, media.id))
          .where(and(eq(subtitles.id, subtitleId), isVisible(request.userId)))
          .get()
      : undefined;
    if (!line?.itemId) return reply.code(404).send({ error: "There is no video for this line" });
    const id = newPlaybackId();
    const { itemId, mediaSourceId, language } = line;
    const playlist = await loadPlaylist(jf, request.userId, id, { itemId, mediaSourceId, language });
    if (playlist === null) return reply.code(404).send({ error: "This episode has no video file in Jellyfin" });
    const clip = cutScene(playlist, line.startTime, line.endTime, deps.sceneSettings);
    if (!clip) return reply.code(404).send({ error: "This line is outside the video" });
    share(id, request.userId, { ...clip, itemId });
    return reply.code(201).send({ id, offset: clip.offset, start: clip.start, end: clip.end });
  });

  /**
   * Eine ganze Folge oder einen Film schauen. Wer keine Admin-Rechte hat, darf das nur, wenn der Admin es erlaubt,
   * und nur bei Titeln, die für ihn freigegeben sind. `quality` ist die Obergrenze des Geräts.
   */
  app.post<{ Params: { id: string }; Body: { quality?: string } | null }>("/api/media-units/:id/playback", async (request, reply) => {
    if (!mayWatch(request)) return reply.code(403).send({ error: "Only admins can watch whole episodes on this server" });
    const jf = session(reply);
    if (!jf) return reply;
    const unitId = Number(request.params.id);
    const unit = Number.isInteger(unitId) ? await getMediaUnit(db, unitId, request.userId) : null;
    if (!unit?.jellyfinItemId) return reply.code(404).send({ error: "There is no video for this title" });
    const allowed = deps.sceneSettings.videoQuality;
    const wanted = videoQualities.find((quality) => quality === request.body?.quality) ?? allowed;

    const id = newPlaybackId();
    const playlist = await loadPlaylist(jf, request.userId, id, {
      itemId: unit.jellyfinItemId,
      mediaSourceId: unit.jellyfinMediaSourceId,
      language: unit.mediaLanguage,
      quality: lowerQuality(wanted, allowed),
    });
    const clip = playlist && cutScene(playlist, 0, Number.POSITIVE_INFINITY);
    if (!clip) return reply.code(404).send({ error: "This title has no video file in Jellyfin" });
    share(id, request.userId, { ...clip, itemId: unit.jellyfinItemId, mediaUnitId: unit.id });
    return reply.code(201).send({ id, duration: clip.end, maxQuality: allowed });
  });

  /** Playlist (scene.m3u8) und Videostücke (0.ts, 1.ts, …) einer vorbereiteten Szene oder Folge */
  app.get<{ Params: { id: string; file: string } }>("/api/jellyfin/playback/:id/:file", async (request, reply) => {
    const jf = session(reply);
    if (!jf) return reply;
    const scene = scenes.get(request.params.id, request.userId);
    if (!scene) return reply.code(404).send({ error: "This scene is no longer available" });
    if (scene.mediaUnitId !== undefined && !(mayWatch(request) && (await getMediaUnit(db, scene.mediaUnitId, request.userId)))) {
      return reply.code(403).send({ error: "This title is not shared with you" });
    }
    if (request.params.file === "scene.m3u8") {
      return reply.header("content-type", "application/vnd.apple.mpegurl").header("cache-control", "no-store").send(scene.playlist);
    }
    const uri = /^\d+\.ts$/.test(request.params.file) ? scene.segments[Number.parseInt(request.params.file, 10)] : undefined;
    if (!uri) return reply.code(404).send({ error: "Not part of the scene" });
    const response = await jf.client.fetchRaw(jf.session, `/Videos/${scene.itemId}/${uri}`);
    // Kurz im Browser behalten: So spielt er Vorgeladenes ab, ohne es noch einmal zu holen
    return relay(response, reply, "private, max-age=3600");
  });

  /** Wiedergabe beendet: Jellyfin hört auf umzuwandeln. Sonst liefe das beim Lernen für mehrere Folgen gleichzeitig. */
  app.delete<{ Params: { id: string } }>("/api/jellyfin/playback/:id", async (request, reply) => {
    const jf = session(reply);
    if (!jf || !validId(request.params.id, reply)) return reply;
    scenes.remove(request.params.id, request.userId);
    const query = new URLSearchParams({ deviceId: `watchabulary-${request.userId}`, playSessionId: request.params.id });
    const response = await jf.client.fetchRaw(jf.session, `/Videos/ActiveEncodings?${query}`, { method: "DELETE" });
    await response.body?.cancel();
    return reply.code(204).send();
  });
}
