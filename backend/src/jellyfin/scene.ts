import { randomUUID } from "node:crypto";

/** Mehr geht nicht vor und nach dem Satz, damit Nutzer nur kurze Szenen bekommen (Sekunden) */
export const MAX_SCENE_MARGIN = 10;

export const videoQualities = ["480p", "720p", "1080p", "original"] as const;
export type VideoQuality = (typeof videoQualities)[number];

/** Wie Szenen aussehen. Stellt der Admin für alle ein. */
export interface SceneSettings {
  videoQuality: VideoQuality;
  /** Sekunden vor dem Beginn der Untertitelzeile */
  sceneLeadIn: number;
  /** Sekunden nach ihrem Ende */
  sceneLeadOut: number;
}

export const DEFAULT_SCENE_SETTINGS: SceneSettings = { videoQuality: "1080p", sceneLeadIn: 2, sceneLeadOut: 2 };

/** Obergrenzen je Stufe, vergrößert wird nie. Bitraten in Bit/s. */
const QUALITY_LIMITS: Record<VideoQuality, { bitrate: number; width?: number; height?: number }> = {
  "480p": { bitrate: 1_500_000, width: 854, height: 480 },
  "720p": { bitrate: 4_000_000, width: 1280, height: 720 },
  "1080p": { bitrate: 8_000_000, width: 1920, height: 1080 },
  original: { bitrate: 40_000_000 },
};

/**
 * Bildqualität als Parameter für Jellyfin. Ohne VideoBitRate rechnet es mit fast keiner Datenrate und
 * verkleinert das Bild auf 416 × 234, sobald es umwandeln muss (z. B. aus HEVC).
 */
export function qualityQuery(quality: VideoQuality): Record<string, string> {
  const { bitrate, width, height } = QUALITY_LIMITS[quality];
  return {
    VideoBitRate: String(bitrate),
    AudioBitRate: "192000",
    // 10-Bit-H.264, bei Anime häufig, spielen Browser meist nicht ab. Jellyfin reicht es sonst unverändert durch.
    MaxVideoBitDepth: "8",
    ...(width && height ? { MaxWidth: String(width), MaxHeight: String(height) } : {}),
  };
}

/** Die niedrigere der beiden Stufen: Ein Gerät darf weniger verlangen als der Admin erlaubt, aber nicht mehr */
export const lowerQuality = (a: VideoQuality, b: VideoQuality): VideoQuality =>
  videoQualities[Math.min(videoQualities.indexOf(a), videoQualities.indexOf(b))];

/** So lange nach dem letzten Abruf gilt eine Szene noch, danach muss sie neu angefordert werden. */
const MAX_AGE_MS = 60 * 60 * 1000;
/** So viele Szenen pro Nutzer gleichzeitig (Karte, großer Player, mehrere Tabs) */
const MAX_PER_USER = 10;

/** Ausschnitt einer Folge: nur die Videostücke, in denen die Szene liegt. Zeiten in Sekunden. */
export interface SceneClip {
  /** Playlist für den Browser, die Stücke heißen darin 0.ts, 1.ts, … */
  playlist: string;
  /** Adressen der Stücke bei Jellyfin, relativ zu /Videos/{id}/ */
  segments: string[];
  /** Stelle der Folge, an der der Ausschnitt beginnt */
  offset: number;
  /** Beginn und Ende der Szene im Ausschnitt, mit Vor- und Nachlauf */
  start: number;
  end: number;
}

/**
 * Schneidet aus der Playlist einer ganzen Folge die Szene heraus, mit Vor- und Nachlauf, aber nie über Anfang
 * oder Ende des Videos hinaus. null, wenn sie außerhalb des Videos liegt.
 */
export function cutScene(
  playlist: string,
  startMs: number,
  endMs: number,
  { sceneLeadIn, sceneLeadOut }: Pick<SceneSettings, "sceneLeadIn" | "sceneLeadOut"> = DEFAULT_SCENE_SETTINGS,
): SceneClip | null {
  const from = Math.max(0, startMs / 1000 - sceneLeadIn);
  const to = endMs / 1000 + sceneLeadOut;
  const segments: { uri: string; duration: number }[] = [];
  let offset: number | null = null;
  let position = 0;
  let duration: number | null = null;
  for (const line of playlist.split(/\r?\n/)) {
    if (line.startsWith("#EXTINF:")) duration = Number.parseFloat(line.slice(8));
    if (!line || line.startsWith("#") || duration === null) continue;
    if (position + duration > from && position < to) {
      offset ??= position;
      segments.push({ uri: line, duration });
    }
    position += duration;
    duration = null;
  }
  if (offset === null) return null;

  return {
    playlist: [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segments.map((s) => s.duration)))}`,
      "#EXT-X-MEDIA-SEQUENCE:0",
      ...segments.flatMap((segment, i) => [`#EXTINF:${segment.duration.toFixed(6)},`, `${i}.ts`]),
      "#EXT-X-ENDLIST",
      "",
    ].join("\n"),
    segments: segments.map((segment) => segment.uri),
    offset,
    start: from - offset,
    // `position` ist jetzt das Ende des Videos
    end: Math.min(to, position) - offset,
  };
}

export interface ScenePlayback extends SceneClip {
  itemId: string;
  /** Nur bei einer ganzen Folge oder einem Film: wird bei jedem Stück geprüft, damit ein Entzug sofort gilt */
  mediaUnitId?: number;
}

export const newPlaybackId = () => randomUUID().replaceAll("-", "");

/**
 * Freigegebene Szenen und Folgen im Speicher. Der Browser kennt nur die ID und die Nummer eines Stücks, er kann also
 * weder andere Stellen noch andere Videos anfordern.
 */
export function createScenePlaybacks(now: () => number = Date.now) {
  const playbacks = new Map<string, { userId: number; usedAt: number; playback: ScenePlayback }>();

  return {
    add(id: string, userId: number, playback: ScenePlayback) {
      for (const [key, entry] of playbacks) if (now() - entry.usedAt > MAX_AGE_MS) playbacks.delete(key);
      const own = [...playbacks].filter(([, entry]) => entry.userId === userId).sort(([, a], [, b]) => a.usedAt - b.usedAt);
      for (const [key] of own.slice(0, Math.max(0, own.length - MAX_PER_USER + 1))) playbacks.delete(key);
      playbacks.set(id, { userId, usedAt: now(), playback });
    },
    get(id: string, userId: number): ScenePlayback | null {
      const entry = playbacks.get(id);
      if (!entry || entry.userId !== userId || now() - entry.usedAt > MAX_AGE_MS) return null;
      entry.usedAt = now();
      return entry.playback;
    },
    remove(id: string, userId: number) {
      if (playbacks.get(id)?.userId === userId) playbacks.delete(id);
    },
  };
}
