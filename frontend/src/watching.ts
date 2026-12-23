import { onBeforeUnmount, ref, watch, type Ref } from "vue";

import { api, type VideoQuality } from "./api/client";
import { currentUser } from "./auth";
import { isPhone } from "./layout";
import { attachVideo } from "./playback";
import { t } from "./i18n";

/** Von niedrig nach hoch, wie im Backend */
export const videoQualities: VideoQuality[] = ["480p", "720p", "1080p", "original"];

function stored<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ohne Speicher (z. B. privates Fenster) gilt es nur bis zum Neuladen
  }
}

/** Obergrenze für dieses Gerät. "auto": am Handy 720p, sonst so gut, wie der Admin es erlaubt */
const QUALITY_KEY = "watchabulary.watch-quality";
export const watchQuality = ref<VideoQuality | "auto">(stored(QUALITY_KEY, "auto"));
watch(watchQuality, (value) => store(QUALITY_KEY, value));

/** Wo man aufgehört hat, je Nutzer und Folge in Sekunden. Zuletzt Geschautes steht hinten. */
const POSITIONS_KEY = "watchabulary.watched";
const MAX_POSITIONS = 100;
/** So kurz vor Schluss gilt eine Folge als gesehen, der Abspann zählt nicht */
const END_SECONDS = 90;

type Positions = [key: string, seconds: number][];
const positionKey = (unitId: number) => `${currentUser.value?.id}:${unitId}`;
const savedPosition = (unitId: number) => stored<Positions>(POSITIONS_KEY, []).find(([key]) => key === positionKey(unitId))?.[1] ?? 0;

function savePosition(unitId: number, seconds: number, duration: number) {
  const key = positionKey(unitId);
  const others = stored<Positions>(POSITIONS_KEY, []).filter(([other]) => other !== key);
  const finished = seconds < 5 || seconds > duration - Math.min(END_SECONDS, duration * 0.1);
  store(POSITIONS_KEY, (finished ? others : [...others, [key, Math.floor(seconds)]]).slice(-MAX_POSITIONS));
}

/** Bricht das Video öfter als so ab (ms), hilft neu anfordern nicht mehr */
const RETRY_AFTER_MS = 30_000;
const SAVE_EVERY_SECONDS = 5;

/** Spielt eine ganze Folge in einem <video> ab und merkt sich, wo man aufgehört hat. */
export function useEpisodePlayback(video: Ref<HTMLVideoElement | null>, unitId: () => number) {
  const error = ref<string | null>(null);
  const loading = ref(false);
  const playing = ref(false);
  /** Sekunden */
  const time = ref(0);
  const duration = ref(0);
  const maxQuality = ref<VideoQuality>("original");

  let session: { id: string; unitId: number; detach: () => void } | null = null;
  /** Zählt mit, damit eine überholte Anfrage nichts mehr abspielt */
  let request = 0;
  let retriedAt = 0;
  let savedAt = 0;

  function save() {
    if (session && duration.value) savePosition(session.unitId, time.value, duration.value);
    savedAt = time.value;
  }

  // Jellyfin rechnet sonst noch eine Weile an einer Folge weiter, die niemand mehr sieht
  const release = (id: string) => void api.stopJellyfinPlayback(id).catch(() => {});

  function close() {
    request++;
    if (!session) return;
    save();
    const { id, detach } = session;
    session = null;
    detach();
    release(id);
    playing.value = false;
    loading.value = false;
  }

  function fail(message: string) {
    close();
    error.value = message;
    loading.value = false;
  }

  /** `from` in Sekunden, sonst geht es dort weiter, wo man aufgehört hat */
  async function open(options: { from?: number; paused?: boolean } = {}) {
    close();
    const current = request;
    const unit = unitId();
    error.value = null;
    loading.value = true;
    try {
      const quality = watchQuality.value === "auto" ? (isPhone.value ? "720p" : undefined) : watchQuality.value;
      const prepared = await api.prepareEpisode(unit, quality);
      const el = video.value;
      if (current !== request || !el) return release(prepared.id);
      maxQuality.value = prepared.maxQuality;
      duration.value = prepared.duration;
      const start = Math.min(options.from ?? savedPosition(unit), Math.max(0, prepared.duration - 1));
      time.value = start;
      const detach = attachVideo(el, `/api/jellyfin/playback/${prepared.id}/scene.m3u8`, start, onFail, [403, 404]);
      if (!detach) {
        release(prepared.id);
        return fail(t("This browser cannot play the video."));
      }
      session = { id: prepared.id, unitId: unit, detach };
      if (options.paused) loading.value = false;
      else play();
    } catch (e) {
      if (current === request) fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** Nach einer langen Pause oder einem Neustart kennt der Server das Video nicht mehr. Dann einmal neu anfordern. */
  function onFail(status?: number) {
    if (status === 403) return fail(t("You cannot watch this title. It may no longer be shared with you."));
    if (Date.now() - retriedAt < RETRY_AFTER_MS) return fail(t("The video could not be loaded."));
    retriedAt = Date.now();
    void open({ from: time.value, paused: video.value?.paused });
  }

  function play() {
    // Ohne Klick auf die Seite erlaubt der Browser keinen Ton, dann bleibt der Knopf zum Abspielen stehen
    video.value?.play().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "NotAllowedError") loading.value = false;
    });
  }

  function seek(seconds: number) {
    const el = video.value;
    if (!el || !session) return;
    time.value = Math.max(0, Math.min(seconds, duration.value));
    el.currentTime = time.value;
  }

  const events = {
    play: () => (playing.value = true),
    pause: () => {
      playing.value = false;
      save();
    },
    waiting: () => (loading.value = true),
    playing: () => (loading.value = false),
    seeked: () => (loading.value = false),
    timeupdate: () => {
      const el = video.value;
      if (!el || !session || el.seeking || el.readyState < 2) return;
      time.value = el.currentTime;
      if (Math.abs(time.value - savedAt) >= SAVE_EVERY_SECONDS) save();
    },
  };

  watch(watchQuality, () => session && open({ from: time.value, paused: !playing.value }));
  window.addEventListener("pagehide", save);
  onBeforeUnmount(() => {
    window.removeEventListener("pagehide", save);
    close();
  });

  return { error, loading, playing, time, duration, maxQuality, open, close, play, seek, events };
}
