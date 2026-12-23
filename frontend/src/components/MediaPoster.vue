<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { VocabularyProgress, WordPositions } from "../api/client";
import { useMediaPositions, useSeen } from "../positions";
import ProgressBar from "./ProgressBar.vue";
import { formatPercent } from "../i18n";

const props = defineProps<{
  src: string | null;
  title: string;
  subtitle?: string;
  progress?: VocabularyProgress;
  /** Wo die gelernten Wörter liegen, falls schon geladen */
  positions?: WordPositions | null;
  /** Ganzes Werk: Die Stellen lädt das Poster selbst, sobald es zu sehen ist */
  mediaId?: number;
  /** poster = 2:3 (Serie, Film, Staffel), thumb = 16:9 (Folge) */
  shape?: "poster" | "thumb";
}>();

const frame = ref<HTMLElement | null>(null);
const seen = useSeen(frame);
const own = useMediaPositions(
  () => props.mediaId,
  () => (seen.value && props.mediaId !== undefined ? props.progress : undefined),
);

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
    <div ref="frame" class="poster-frame">
      <img v-if="src && !failed" :src="src" :alt="title" loading="lazy" @error="failed = true" />
      <div v-else class="poster-placeholder" :style="{ '--hue': hue }">
        <span>{{ initials }}</span>
      </div>
      <span v-if="progress" class="poster-percent">{{ formatPercent(progress.percent) }}</span>
      <ProgressBar v-if="progress" :progress="progress" :positions="positions ?? own?.media" compact class="poster-progress" />
    </div>
    <figcaption>
      <strong>{{ title }}</strong>
      <span v-if="subtitle" class="muted">{{ subtitle }}</span>
    </figcaption>
  </figure>
</template>
