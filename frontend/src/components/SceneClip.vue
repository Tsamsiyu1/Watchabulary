<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import type { SceneRequest } from "../api/client";
import { preloadScene, useScenePlayback } from "../playback";
import { currentScene, playScene } from "../scene";
import { t } from "../i18n";

/**
 * Szene direkt in der Lernkarte, mit Bild oder nur mit Ton. Bleibt über die Karten hinweg bestehen. Mit Bild spielt ein Klick
 * in die Mitte sie noch einmal, rechts kommt eine andere, und der Satz steht als Untertitel im Bild (Slot `subtitle`).
 */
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

const playLabel = computed(() => (started.value && !blocked.value ? t("Replay scene") : t("Play scene")));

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
        disablepictureinpicture
        disableremoteplayback
        @timeupdate="onTimeUpdate"
        @playing="onPlaying"
        @play="playing = true"
        @pause="playing = false"
        @contextmenu.prevent
      />
      <!-- Ohne die Leiste des Browsers: Die Bedienung liegt auf dem Bild. mousedown.prevent lässt den Fokus im Lückentext. -->
      <template v-if="!audioOnly">
        <button type="button" :class="['clip-replay', { idle: !playing && !loading, cover: !started }]" :title="`${playLabel} (S)`" :aria-label="playLabel" @mousedown.prevent @click="play">
          <span class="clip-icon">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path v-if="!started || blocked" d="M7 4.5v15l12-7.5z" fill="currentColor" />
              <template v-else><path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5" /><path d="M4 4v4.5h4.5" /></template>
            </svg>
          </span>
        </button>
        <button v-if="hasOther" type="button" class="clip-other" :title="`${t('Play a different scene with this word')} (O)`" :aria-label="t('Other scene')" :disabled="busy" @mousedown.prevent @click="emit('other')">
          <span class="clip-icon">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17 1l4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><path d="M7 23l-4-4 4-4" /><path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </span>
        </button>
        <button v-if="!concealed" type="button" class="clip-enlarge" :title="t('Enlarge')" :aria-label="t('Enlarge')" @mousedown.prevent @click="enlarge">
          <span class="clip-icon">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 4h6v6" /><path d="M20 4l-7 7" /><path d="M10 20H4v-6" /><path d="M4 20l7-7" />
            </svg>
          </span>
        </button>
        <p v-if="loading && !error" class="scene-status">{{ t("Preparing video …") }}</p>
        <div v-if="$slots.subtitle" class="clip-subtitle"><slot name="subtitle" /></div>
      </template>
    </div>
    <p v-if="error" class="error">{{ error }}</p>
    <div v-if="audioOnly" class="clip-actions">
      <button type="button" class="play" @click="play">
        <template v-if="loading">{{ t("Preparing audio …") }}</template>
        <template v-else-if="playing">{{ t("♪ Playing …") }}</template>
        <template v-else>{{ started && !blocked ? t("↺ Replay") : t("▶ Play audio") }} <kbd>S</kbd></template>
      </button>
      <button v-if="hasOther" type="button" class="play" :title="t('Play a different scene with this word')" :disabled="busy" @click="emit('other')">
        ⇄ {{ t("Other scene") }} <kbd>O</kbd>
      </button>
      <button v-if="!concealed" type="button" class="play" @click="enlarge">{{ t("Watch scene") }}</button>
    </div>
  </div>
</template>
