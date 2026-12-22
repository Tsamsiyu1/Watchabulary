<script setup lang="ts">
import Hls from "hls.js";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import { api, formatTime, type SceneRequest } from "../api/client";
import { closeScene } from "../scene";

const props = defineProps<{ scene: SceneRequest }>();

/** Etwas Vorlauf und Nachlauf, damit der Satz nicht abgeschnitten wirkt. */
const LEAD_IN_MS = 2000;
const LEAD_OUT_MS = 1000;

const video = ref<HTMLVideoElement | null>(null);
const error = ref<string | null>(null);
const loading = ref(true);
/** Nach "Keep watching" läuft das Video über das Szenenende hinaus. */
const unlimited = ref(false);
let hls: Hls | null = null;

/** Japanische Tonspur pro Video merken, damit nicht jedes Mal nachgefragt wird. */
const audioCache = new Map<string, number | null>();

const sceneStart = () => Math.max(0, ((props.scene.startTime ?? 0) - LEAD_IN_MS) / 1000);
const sceneEnd = () =>
  props.scene.endTime !== undefined ? (props.scene.endTime + LEAD_OUT_MS) / 1000 : Number.POSITIVE_INFINITY;

async function audioIndex(): Promise<number | null> {
  const key = `${props.scene.itemId}:${props.scene.mediaSourceId ?? ""}`;
  if (!audioCache.has(key)) {
    const sources = await api.jellyfinSources(props.scene.itemId).catch(() => []);
    const source = sources.find((s) => s.id === props.scene.mediaSourceId) ?? sources[0];
    audioCache.set(key, source?.japaneseAudioIndex ?? null);
  }
  return audioCache.get(key) ?? null;
}

async function load() {
  error.value = null;
  loading.value = true;
  unlimited.value = props.scene.endTime === undefined;
  hls?.destroy();
  hls = null;

  const el = video.value;
  if (!el) return;

  const params = new URLSearchParams({ mediaSourceId: props.scene.mediaSourceId ?? props.scene.itemId });
  const audio = await audioIndex();
  if (audio !== null) params.set("audioStreamIndex", String(audio));
  const url = `/api/jellyfin/videos/${props.scene.itemId}/master.m3u8?${params}`;
  const start = sceneStart();

  if (Hls.isSupported()) {
    hls = new Hls({
      startPosition: start,
      xhrSetup: (xhr) => {
        xhr.withCredentials = true;
      },
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        error.value =
          data.response?.code === 403
            ? "No access to Jellyfin. Is your account still linked?"
            : "The video could not be loaded.";
        loading.value = false;
      }
    });
    hls.loadSource(url);
    hls.attachMedia(el);
  } else if (el.canPlayType("application/vnd.apple.mpegurl")) {
    // Safari spielt HLS selbst ab
    el.src = url;
    el.addEventListener("loadedmetadata", () => (el.currentTime = start), { once: true });
  } else {
    error.value = "This browser cannot play the video.";
    loading.value = false;
    return;
  }
  el.play().catch(() => {
    // Autoplay kann blockiert sein, dann startet man selbst
  });
}

function onTimeUpdate() {
  const el = video.value;
  if (!el) return;
  if (loading.value && el.currentTime > 0) loading.value = false;
  if (!unlimited.value && el.currentTime >= sceneEnd()) el.pause();
}

function replay() {
  const el = video.value;
  if (!el) return;
  unlimited.value = props.scene.endTime === undefined;
  el.currentTime = sceneStart();
  el.play();
}

function keepWatching() {
  unlimited.value = true;
  video.value?.play();
}

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") closeScene();
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  load();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  hls?.destroy();
});
watch(() => props.scene, load);
</script>

<template>
  <div class="scene-backdrop" @click.self="closeScene">
    <div class="scene card" role="dialog" aria-label="Scene">
      <header class="scene-head">
        <div>
          <strong>{{ scene.title }}</strong>
          <span v-if="scene.startTime !== undefined" class="muted"> · {{ formatTime(scene.startTime) }}</span>
        </div>
        <button type="button" class="close" aria-label="Close" @click="closeScene">×</button>
      </header>

      <div class="scene-video">
        <video ref="video" controls playsinline @timeupdate="onTimeUpdate" @playing="loading = false" />
        <p v-if="loading && !error" class="scene-status">Preparing video …</p>
        <p v-if="error" class="scene-status error">{{ error }}</p>
      </div>

      <p v-if="scene.text" class="scene-text" lang="ja">{{ scene.text }}</p>

      <div class="scene-actions">
        <button v-if="scene.startTime !== undefined" type="button" @click="replay">↺ Replay scene</button>
        <button v-if="!unlimited" type="button" @click="keepWatching">Keep watching</button>
      </div>
    </div>
  </div>
</template>
