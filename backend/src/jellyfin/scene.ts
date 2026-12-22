import { randomUUID } from "node:crypto";

/** Etwas Vorlauf und Nachlauf, damit der Satz nicht abgeschnitten wirkt. */
const LEAD_IN_MS = 2000;
const LEAD_OUT_MS = 1000;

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

/** Schneidet aus der Playlist einer ganzen Folge die Szene heraus. null, wenn sie außerhalb des Videos liegt. */
export function cutScene(playlist: string, startMs: number, endMs: number): SceneClip | null {
  const from = Math.max(0, startMs - LEAD_IN_MS) / 1000;
  const to = (endMs + LEAD_OUT_MS) / 1000;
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
    end: to - offset,
  };
}

export interface ScenePlayback extends SceneClip {
  itemId: string;
}

export const newPlaybackId = () => randomUUID().replaceAll("-", "");

/**
 * Freigegebene Szenen im Speicher. Der Browser kennt nur die ID und die Nummer eines Stücks, er kann also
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
