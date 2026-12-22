import Hls from "hls.js";
import { onBeforeUnmount, ref, watch, type Ref } from "vue";

import { api, type SceneRequest } from "./api/client";

/** Wie Szenen beim Lernen laufen. Gilt pro Gerät: am Handy will man oft etwas anderes als am PC. */
export interface PlaybackSettings {
  /** Szene von selbst abspielen, sobald eine Karte erscheint */
  autoplay: boolean;
  /** Video in der Karte zeigen */
  video: boolean;
  /** Nur den Ton abspielen. Schließt `video` aus. */
  audioOnly: boolean;
}

const STORAGE_KEY = "watchabulary.playback";
const defaults: PlaybackSettings = { autoplay: true, video: true, audioOnly: false };

function stored(): PlaybackSettings {
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<PlaybackSettings>) };
  } catch {
    return { ...defaults };
  }
}

export const playback = ref<PlaybackSettings>(stored());

watch(playback, (value) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Ohne Speicher (z. B. privates Fenster) gilt die Einstellung nur bis zum Neuladen
  }
});

export function togglePlayback(key: keyof PlaybackSettings) {
  const next = { ...playback.value, [key]: !playback.value[key] };
  if (key === "video" && next.video) next.audioOnly = false;
  if (key === "audioOnly" && next.audioOnly) next.video = false;
  // Autoplay braucht etwas zum Abspielen
  if (key === "autoplay" && next.autoplay && !next.video && !next.audioOnly) next.video = true;
  if (!next.video && !next.audioOnly) next.autoplay = false;
  playback.value = next;
}

/** Etwas Vorlauf und Nachlauf, damit der Satz nicht abgeschnitten wirkt. */
const LEAD_IN_MS = 2000;
const LEAD_OUT_MS = 1000;

/** Sekunden, die beim Weiterschauen ohne Ende im Voraus geladen werden (hls.js nimmt sonst bis zu zehn Minuten) */
const BUFFER_AHEAD = 30;

/** Japanische Tonspur pro Video merken, damit nicht jedes Mal nachgefragt wird. */
const audioCache = new Map<string, number | null>();

const videoKey = (scene: SceneRequest) => `${scene.itemId}:${scene.mediaSourceId ?? ""}`;

async function audioIndex(scene: SceneRequest): Promise<number | null> {
  const key = videoKey(scene);
  if (!audioCache.has(key)) {
    const sources = await api.jellyfinSources(scene.itemId).catch(() => null);
    // Bei einem Fehler nichts merken, sonst fehlte die Tonspur bis zum Neuladen
    if (!sources) return null;
    const source = sources.find((s) => s.id === scene.mediaSourceId) ?? sources[0];
    audioCache.set(key, source?.japaneseAudioIndex ?? null);
  }
  return audioCache.get(key) ?? null;
}

/**
 * Spielt Szenen in einem <video> ab. Liegt die nächste Szene in derselben Folge, wird nur gesprungen,
 * statt die Folge neu zu laden.
 */
export function useScenePlayback(video: Ref<HTMLVideoElement | null>) {
  const error = ref<string | null>(null);
  const loading = ref(false);
  /** Der Browser erlaubt Ton erst nach einem Klick auf die Seite */
  const blocked = ref(false);
  /** Läuft über das Szenenende hinaus ("Keep watching") */
  const unlimited = ref(false);

  let scene: SceneRequest | null = null;
  let hls: Hls | null = null;
  let loadedKey: string | null = null;
  let playSessionId: string | null = null;
  /** Laden ruht, weil die Szene vollständig da ist */
  let idle = false;
  /** Zählt mit, damit eine überholte Anfrage nichts mehr abspielt */
  let request = 0;

  const start = () => Math.max(0, ((scene?.startTime ?? 0) - LEAD_IN_MS) / 1000);
  const end = () => (scene?.endTime !== undefined ? (scene.endTime + LEAD_OUT_MS) / 1000 : Number.POSITIVE_INFINITY);

  /** Liegt ab `from` alles bis zum Ende der Szene im Puffer? */
  function covered(from: number): boolean {
    const buffered = video.value?.buffered;
    if (!buffered || unlimited.value) return false;
    // Etwas mehr als die Szene, sonst bleibt das Video kurz vor ihrem Ende hängen, statt anzuhalten
    const last = Math.min(end() + 0.5, (video.value?.duration || Number.POSITIVE_INFINITY) - 0.1);
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= from + 0.1 && buffered.end(i) >= last) return true;
    }
    return false;
  }

  /** Nicht mehr laden als die Szene: Sonst holt hls.js im Hintergrund die nächsten Minuten der Folge. */
  function rest() {
    if (!hls || idle || !covered(video.value?.currentTime ?? 0)) return;
    idle = true;
    hls.stopLoad();
  }

  function limitBuffer() {
    const ahead = unlimited.value ? BUFFER_AHEAD : Math.min(BUFFER_AHEAD, end() - start() + 1);
    if (hls) Object.assign(hls.config, { maxBufferLength: ahead, maxMaxBufferLength: ahead });
    return ahead;
  }

  /** Ab dieser Stelle weiterladen, falls dort noch etwas fehlt. */
  function load(from: number) {
    if (!hls) return;
    limitBuffer();
    if (covered(from)) return rest();
    idle = false;
    hls.startLoad(from);
  }

  function unload() {
    hls?.destroy();
    hls = null;
    loadedKey = null;
    // Jellyfin rechnet sonst noch eine Weile an einer Folge weiter, die niemand mehr sieht
    if (playSessionId) api.stopJellyfinPlayback(playSessionId).catch(() => {});
    playSessionId = null;
  }

  function fail(message: string) {
    unload();
    error.value = message;
    loading.value = false;
  }

  function run() {
    blocked.value = false;
    video.value?.play().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "NotAllowedError") {
        blocked.value = true;
        loading.value = false;
      }
    });
  }

  async function show(next: SceneRequest) {
    const current = ++request;
    scene = next;
    error.value = null;
    blocked.value = false;
    unlimited.value = next.endTime === undefined;
    loading.value = true;

    const el = video.value;
    if (!el) return;
    if (loadedKey === videoKey(next)) {
      el.currentTime = start();
      load(start());
      run();
      return;
    }

    el.pause();
    unload();
    const params = new URLSearchParams({ mediaSourceId: next.mediaSourceId ?? next.itemId });
    const audio = await audioIndex(next);
    if (current !== request) return;
    if (audio !== null) params.set("audioStreamIndex", String(audio));
    playSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    params.set("playSessionId", playSessionId);
    const url = `/api/jellyfin/videos/${next.itemId}/master.m3u8?${params}`;

    if (Hls.isSupported()) {
      hls = new Hls({
        startPosition: start(),
        maxBufferLength: limitBuffer(),
        maxMaxBufferLength: limitBuffer(),
        // Schon Gesehenes wieder freigeben
        backBufferLength: BUFFER_AHEAD,
        xhrSetup: (xhr) => {
          xhr.withCredentials = true;
        },
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        fail(
          data.response?.code === 403
            ? "No access to Jellyfin. An admin may have to sign in to it again."
            : "The video could not be loaded.",
        );
      });
      idle = false;
      hls.on(Hls.Events.FRAG_BUFFERED, rest);
      hls.loadSource(url);
      hls.attachMedia(el);
    } else if (el.canPlayType("application/vnd.apple.mpegurl")) {
      // Safari spielt HLS selbst ab
      el.src = url;
      el.addEventListener("loadedmetadata", () => (el.currentTime = start()), { once: true });
    } else {
      fail("This browser cannot play the video.");
      return;
    }
    loadedKey = videoKey(next);
    run();
  }

  /** Anhalten, auch wenn gerade noch geladen wird. Die Folge bleibt für die nächste Szene geladen. */
  function stop() {
    request++;
    loading.value = false;
    blocked.value = false;
    video.value?.pause();
    if (hls && !idle) {
      idle = true;
      hls.stopLoad();
    }
  }

  function replay() {
    if (scene) void show(scene);
  }

  function keepWatching() {
    unlimited.value = true;
    load(video.value?.currentTime ?? start());
    run();
  }

  function onTimeUpdate() {
    const el = video.value;
    if (!el || el.paused || el.seeking) return;
    loading.value = false;
    rest();
    if (!unlimited.value && el.currentTime >= end()) el.pause();
  }

  /** Abspielen oder Sprung über die Leiste des Players: Dort kann noch etwas fehlen */
  function resumeLoading() {
    if (idle) load(video.value?.currentTime ?? 0);
  }

  function onPlaying() {
    loading.value = false;
    blocked.value = false;
  }

  onBeforeUnmount(() => {
    request++;
    unload();
  });

  return { error, loading, blocked, unlimited, show, stop, replay, keepWatching, onTimeUpdate, resumeLoading, onPlaying };
}
