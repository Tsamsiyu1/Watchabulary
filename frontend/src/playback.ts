import Hls from "hls.js";
import { onBeforeUnmount, ref, watch, type Ref } from "vue";

import { api, type PreparedScene, type SceneRequest } from "./api/client";
import { videosAllowed } from "./videos";
import { t } from "./i18n";

/** Wie Szenen beim Lernen laufen. Gilt pro Gerät: am Handy will man oft etwas anderes als am PC. */
export interface PlaybackSettings {
  /** Szene von selbst abspielen, sobald eine Karte erscheint */
  autoplay: boolean;
  /** Video in der Karte zeigen */
  video: boolean;
  /** Nur den Ton abspielen. Schließt `video` aus. */
  audioOnly: boolean;
  /** Hörmodus: Bis zur Antwort läuft nur der Ton, der Text der Karte bleibt verdeckt */
  listening: boolean;
  /** Lückentext: Das Wort fehlt im Satz und wird getippt. Geht auch ohne Szene. */
  typing: boolean;
}

const STORAGE_KEY = "watchabulary.playback";
const defaults: PlaybackSettings = { autoplay: true, video: true, audioOnly: false, listening: false, typing: false };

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
  // Im Hörmodus beginnt jede Karte mit dem Ton
  if (key === "listening" && next.listening) next.autoplay = true;
  // Beim Lückentext hört man die Szene
  if (key === "typing" && next.typing) {
    if (!next.video && !next.listening) next.audioOnly = true;
    next.autoplay = true;
  }
  // Autoplay braucht etwas zum Abspielen
  if (key === "autoplay" && next.autoplay && !next.video && !next.audioOnly && !next.listening) next.video = true;
  if (!next.video && !next.audioOnly && !next.listening) next.autoplay = false;
  playback.value = next;
}

/** Sekunden, die bei einer ganzen Folge im Voraus geladen werden (hls.js nimmt sonst bis zu zehn Minuten) */
const BUFFER_AHEAD = 30;

// Jellyfin rechnet sonst noch eine Weile an einer Folge weiter, die niemand mehr sieht
const release = (id: string) => void api.stopJellyfinPlayback(id).catch(() => {});

/** So lange gilt eine vorgeladene Szene. Der Server behält sie etwas länger. */
const PRELOAD_MAX_AGE_MS = 45 * 60_000;

interface Preload {
  startedAt: number;
  prepared: Promise<PreparedScene>;
  abort: AbortController;
}
const preloads = new Map<number, Preload>();

function discard(subtitleId: number) {
  const preload = preloads.get(subtitleId);
  if (!preload) return;
  preloads.delete(subtitleId);
  preload.abort.abort();
  preload.prepared.then(({ id }) => release(id)).catch(() => {});
}

/**
 * Szene der nächsten Karte schon laden, damit sie sofort startet. Die Videostücke landen im Cache des Browsers.
 * Vorgeladenes außer `next` und `keep` (Szene der aktuellen Karte) wird verworfen.
 */
export function preloadScene(next: SceneRequest | null, keep?: SceneRequest | null) {
  const wanted = next?.subtitleId;
  for (const id of [...preloads.keys()]) if (id !== wanted && id !== keep?.subtitleId) discard(id);
  // Zwei Wörter aus demselben Satz: Die Szene ist schon da
  if (wanted === undefined || wanted === keep?.subtitleId || preloads.has(wanted)) return;

  const abort = new AbortController();
  const prepared = api.prepareScene(wanted);
  preloads.set(wanted, { startedAt: Date.now(), prepared, abort });
  void (async () => {
    const base = `/api/jellyfin/playback/${(await prepared).id}`;
    const load = (file: string) => fetch(`${base}/${file}`, { credentials: "same-origin", signal: abort.signal });
    const playlist = await (await load("scene.m3u8")).text();
    // Nacheinander, so wie Jellyfin die Stücke auch erzeugt
    for (const line of playlist.split("\n")) if (line && !line.startsWith("#")) await (await load(line)).arrayBuffer();
  })().catch(() => {
    // Klappt es nicht, wird die Szene erst beim Abspielen geladen
  });
}

// Etwa beim Wechsel vom WLAN in mobile Daten: auch das laufende Vorausladen abbrechen
watch(videosAllowed, (allowed) => allowed || preloadScene(null), { flush: "sync" });

/** Vorgeladene Szene verwenden oder jetzt vorbereiten */
async function takeScene(subtitleId: number): Promise<PreparedScene> {
  const preload = preloads.get(subtitleId);
  if (preload && Date.now() - preload.startedAt < PRELOAD_MAX_AGE_MS) {
    preloads.delete(subtitleId);
    const prepared = await preload.prepared.catch(() => null);
    if (prepared) return prepared;
  } else if (preload) {
    discard(subtitleId);
  }
  return api.prepareScene(subtitleId);
}

const sceneKey = (scene: SceneRequest) =>
  scene.subtitleId !== undefined ? `scene:${scene.subtitleId}` : `${scene.itemId}:${scene.mediaSourceId ?? ""}`;

/** Adresse der ganzen Folge mit der Tonspur in der Lernsprache. Der Server erlaubt sie nur Admins. */
async function episodeUrl(scene: SceneRequest, playSessionId: string) {
  const params = new URLSearchParams({ mediaSourceId: scene.mediaSourceId ?? scene.itemId, playSessionId });
  const sources = await api.jellyfinSources(scene.itemId).catch(() => []);
  const audio = (sources.find((s) => s.id === scene.mediaSourceId) ?? sources[0])?.audioIndex;
  if (audio !== null && audio !== undefined) params.set("audioStreamIndex", String(audio));
  return `/api/jellyfin/videos/${scene.itemId}/master.m3u8?${params}`;
}

/**
 * Lädt eine HLS-Adresse in das <video>, ab `start` (Sekunden). Gibt zurück, wie man es wieder entlädt, oder null, wenn der
 * Browser das nicht kann. `onFail` bekommt den HTTP-Status, falls es einen gibt. Bei einem Status aus `giveUpOn`
 * kommt es sofort, sonst versucht hls.js es erst etwa eine halbe Minute lang weiter.
 */
export function attachVideo(el: HTMLVideoElement, url: string, start: number, onFail: (status?: number) => void, giveUpOn: number[] = []): (() => void) | null {
  if (Hls.isSupported()) {
    const hls = new Hls({
      startPosition: start,
      maxBufferLength: BUFFER_AHEAD,
      maxMaxBufferLength: BUFFER_AHEAD,
      // Schon Gesehenes wieder freigeben
      backBufferLength: BUFFER_AHEAD,
      xhrSetup: (xhr) => {
        xhr.withCredentials = true;
      },
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      const status = data.response?.code;
      if (data.fatal || (status !== undefined && giveUpOn.includes(status))) onFail(status);
    });
    hls.loadSource(url);
    hls.attachMedia(el);
    return () => hls.destroy();
  }
  if (!el.canPlayType("application/vnd.apple.mpegurl")) return null;
  // Safari spielt HLS selbst ab
  const listeners = new AbortController();
  const { signal } = listeners;
  el.addEventListener("loadedmetadata", () => (el.currentTime = start), { once: true, signal });
  el.addEventListener("error", () => onFail(), { signal });
  el.src = url;
  return () => {
    listeners.abort();
    el.removeAttribute("src");
    el.load();
  };
}

/**
 * Spielt Szenen in einem <video> ab. Der Server gibt dafür nur die Videostücke der Szene heraus. Dieselbe
 * Szene noch einmal abzuspielen lädt nichts neu.
 */
export function useScenePlayback(video: Ref<HTMLVideoElement | null>) {
  const error = ref<string | null>(null);
  const loading = ref(false);
  /** Der Browser erlaubt Ton erst nach einem Klick auf die Seite */
  const blocked = ref(false);
  /** Ganze Folge statt einer Szene */
  const unlimited = ref(false);

  /** Zuletzt verlangte Szene, auch wenn danach die Folge weiterläuft */
  let scene: SceneRequest | null = null;
  let detach: (() => void) | null = null;
  let loadedKey: string | null = null;
  let playSessionId: string | null = null;
  /** Beginn und Ende im geladenen Video und dessen Stelle in der Folge, in Sekunden */
  let range = { start: 0, end: Number.POSITIVE_INFINITY, offset: 0 };
  /** Zählt mit, damit eine überholte Anfrage nichts mehr abspielt */
  let request = 0;

  function unload() {
    detach?.();
    detach = null;
    loadedKey = null;
    if (playSessionId) release(playSessionId);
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

  async function open(next: SceneRequest) {
    const current = ++request;
    error.value = null;
    blocked.value = false;
    unlimited.value = next.subtitleId === undefined;
    loading.value = true;

    const el = video.value;
    if (!el) return;
    if (loadedKey === sceneKey(next)) {
      el.currentTime = range.start;
      run();
      return;
    }

    el.pause();
    unload();
    let url: string;
    if (next.subtitleId !== undefined) {
      try {
        const { id, ...times } = await takeScene(next.subtitleId);
        if (current !== request) return release(id);
        playSessionId = id;
        range = times;
        url = `/api/jellyfin/playback/${id}/scene.m3u8`;
      } catch (e) {
        if (current === request) fail(e instanceof Error ? e.message : String(e));
        return;
      }
    } else {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      url = await episodeUrl(next, id);
      if (current !== request) return;
      playSessionId = id;
      range = { start: (next.startTime ?? 0) / 1000, end: Number.POSITIVE_INFINITY, offset: 0 };
    }

    detach = attachVideo(el, url, range.start, (status) =>
      fail(status === 403 ? t("No access to Jellyfin. An admin may have to check the API key.") : t("The video could not be loaded.")),
    );
    if (!detach) return fail(t("This browser cannot play the video."));
    loadedKey = sceneKey(next);
    run();
  }

  function show(next: SceneRequest) {
    scene = next;
    return open(next);
  }

  /** Anhalten, auch wenn gerade noch geladen wird. Die Szene bleibt geladen. */
  function stop() {
    request++;
    loading.value = false;
    blocked.value = false;
    video.value?.pause();
  }

  function replay() {
    if (scene) void open(scene);
  }

  /** Die Folge ab hier weiterschauen (nur Admins) */
  function keepWatching() {
    if (!scene) return;
    const { itemId, mediaSourceId, title } = scene;
    void open({ itemId, mediaSourceId, title, startTime: (range.offset + (video.value?.currentTime ?? range.start)) * 1000 });
  }

  function onTimeUpdate() {
    const el = video.value;
    if (!el || el.paused || el.seeking) return;
    loading.value = false;
    if (el.currentTime >= range.end) el.pause();
  }

  function onPlaying() {
    loading.value = false;
    blocked.value = false;
  }

  onBeforeUnmount(() => {
    request++;
    unload();
  });

  return { error, loading, blocked, unlimited, show, stop, replay, keepWatching, onTimeUpdate, onPlaying };
}
