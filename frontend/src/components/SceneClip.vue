<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { SceneRequest } from "../api/client";
import { preloadScene, useScenePlayback } from "../playback";
import { currentScene, playScene } from "../scene";
import { t } from "../i18n";

/** Szene direkt in der Lernkarte, mit Bild oder nur mit Ton. Bleibt über die Karten hinweg bestehen. */
const props = defineProps<{
  scene: SceneRequest | null;
  /** Szene der nächsten Karte, wird im Hintergrund geladen */
  next: SceneRequest | null;
  audioOnly: boolean;
  autoplay: boolean;
  /** Über die ganze Breite der Karte */
  large: boolean;
  /** Text und Bild sind noch verdeckt, der große Player würde beides verraten */
  concealed: boolean;
  /** Das Wort kommt noch in anderen Szenen vor */
  hasOther: boolean;
  /** Die andere Szene wird gerade gesucht */
  busy: boolean;
  /** Vorausgeladenes behalten, wenn dieser Player verschwindet: Der nächste braucht es */
  keepPreloaded?: boolean;
}>();
const emit = defineEmits<{ failed: []; other: [] }>();

const video = ref<HTMLVideoElement | null>(null);
const playing = ref(false);
/** Szene dieser Karte wurde schon gestartet (sonst wäre noch das Bild der letzten zu sehen) */
const started = ref(false);
const { error, loading, blocked, show, stop, onTimeUpdate, onPlaying } = useScenePlayback(video);

function play() {
  if (!props.scene) return;
  started.value = true;
  void show(props.scene);
}

/** Beim Aufdecken im Hörmodus noch einmal mit Bild, außer die Szene läuft oder lädt gerade */
function playRevealed() {
  if (!playing.value && !loading.value) play();
}

function reset() {
  stop();
  started.value = false;
  error.value = null;
  if (props.autoplay && !currentScene.value) play();
}

function enlarge() {
  if (props.scene) playScene(props.scene);
}

onMounted(reset);
watch(() => props.scene, reset);
watch(
  () => props.autoplay,
  (on) => {
    if (on && !started.value) play();
  },
);
// Erst die aktuelle Szene laden, dann die nächste
watch([() => props.next, loading], () => {
  if (props.next && !loading.value) preloadScene(props.next, props.scene);
});
onBeforeUnmount(() => props.keepPreloaded || preloadScene(null));
// Im großen Player läuft der Ton sonst doppelt
watch(currentScene, (open) => {
  if (open) stop();
});

watch(error, (message) => {
  if (message) emit("failed");
});

defineExpose({ play, playRevealed });
</script>

<template>
  <div v-show="scene" :class="['clip', { 'clip-audio': audioOnly, 'clip-large': large && !audioOnly }]">
    <div class="clip-screen">
      <video
        ref="video"
        playsinline
        :controls="!audioOnly && started && !blocked"
        @timeupdate="onTimeUpdate"
        @playing="onPlaying"
        @play="playing = true"
        @pause="playing = false"
      />
      <button v-if="!audioOnly && (!started || blocked)" type="button" class="clip-cover" @click="play">
        <span>▶ {{ t("Play scene") }} <kbd>S</kbd></span>
      </button>
      <p v-else-if="!audioOnly && loading && !error" class="scene-status">{{ t("Preparing video …") }}</p>
    </div>
    <p v-if="error" class="error">{{ error }}</p>
    <div class="clip-actions">
      <button v-if="audioOnly || (started && !blocked)" type="button" class="play" @click="play">
        <template v-if="audioOnly && loading">{{ t("Preparing audio …") }}</template>
        <template v-else-if="audioOnly && playing">{{ t("♪ Playing …") }}</template>
        <template v-else>{{ started && !blocked ? t("↺ Replay") : t("▶ Play audio") }} <kbd>S</kbd></template>
      </button>
      <button v-if="hasOther" type="button" class="play" :title="t('Play a different scene with this word')" :disabled="busy" @click="emit('other')">
        ⇄ {{ t("Other scene") }} <kbd>O</kbd>
      </button>
      <button v-if="!concealed" type="button" class="play" @click="enlarge">{{ audioOnly ? t("Watch scene") : t("Enlarge") }}</button>
    </div>
  </div>
</template>
