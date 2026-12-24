<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import { formatTime, type SceneRequest } from "../api/client";
import { currentUser } from "../auth";
import { useScenePlayback } from "../playback";
import { closeScene } from "../scene";
import { t } from "../i18n";

const props = defineProps<{ scene: SceneRequest }>();

const video = ref<HTMLVideoElement | null>(null);
const { error, loading, unlimited, show, replay, keepWatching, onTimeUpdate, onPlaying } = useScenePlayback(video);

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") closeScene();
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  void show(props.scene);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
watch(() => props.scene, show);
</script>

<template>
  <div class="scene-backdrop" @click.self="closeScene">
    <div class="scene card" role="dialog" :aria-label="t('Scene')">
      <header class="scene-head">
        <div>
          <strong>{{ scene.title }}</strong>
          <span v-if="scene.startTime !== undefined" class="muted"> · {{ formatTime(scene.startTime) }}</span>
        </div>
        <button type="button" class="close" :aria-label="t('Close')" @click="closeScene">×</button>
      </header>

      <div class="scene-video">
        <!-- Bei einer einzelnen Szene genügt ein Klick für noch einmal, die Leiste gibt es nur für die ganze Folge -->
        <video ref="video" :controls="unlimited" playsinline disablepictureinpicture disableremoteplayback @click="unlimited || replay()" @timeupdate="onTimeUpdate" @playing="onPlaying" />
        <p v-if="loading && !error" class="scene-status">{{ t("Preparing video …") }}</p>
        <p v-if="error" class="scene-status error">{{ error }}</p>
      </div>

      <p v-if="scene.text" class="scene-text" lang="ja">{{ scene.text }}</p>

      <div class="scene-actions">
        <button v-if="scene.subtitleId !== undefined" type="button" @click="replay">↺ {{ t("Replay scene") }}</button>
        <button v-if="!unlimited && currentUser?.isAdmin" type="button" @click="keepWatching">{{ t("Keep watching") }}</button>
      </div>
    </div>
  </div>
</template>
