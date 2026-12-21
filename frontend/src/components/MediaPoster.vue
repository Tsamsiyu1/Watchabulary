<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { VocabularyProgress } from "../api/client";
import ProgressBar from "./ProgressBar.vue";

const props = defineProps<{
  src: string | null;
  title: string;
  subtitle?: string;
  progress?: VocabularyProgress;
  /** poster = 2:3 (Serie, Film, Staffel), thumb = 16:9 (Folge) */
  shape?: "poster" | "thumb";
}>();

// Bild nicht ladbar (z. B. Jellyfin offline) → Platzhalter
const failed = ref(false);
watch(
  () => props.src,
  () => (failed.value = false),
);

const initials = computed(() => props.title.trim().slice(0, 2));
/** Platzhalterfarbe stabil aus dem Titel ableiten */
const hue = computed(() => [...props.title].reduce((sum, ch) => sum + ch.codePointAt(0)!, 0) % 360);
</script>

<template>
  <figure :class="['media-poster', shape ?? 'poster']">
    <div class="poster-frame">
      <img v-if="src && !failed" :src="src" :alt="title" loading="lazy" @error="failed = true" />
      <div v-else class="poster-placeholder" :style="{ '--hue': hue }">
        <span>{{ initials }}</span>
      </div>
      <span v-if="progress" class="poster-percent">{{ progress.percent }} %</span>
      <ProgressBar v-if="progress" :progress="progress" compact class="poster-progress" />
    </div>
    <figcaption>
      <strong>{{ title }}</strong>
      <span v-if="subtitle" class="muted">{{ subtitle }}</span>
    </figcaption>
  </figure>
</template>
