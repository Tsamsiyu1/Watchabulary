<script setup lang="ts">
import { computed } from "vue";

import type { VocabularyProgress } from "../api/client";

const props = defineProps<{ progress: VocabularyProgress; compact?: boolean }>();

/** Breiten der Abschnitte: gelernt (grün), in Arbeit (orange), Rest grau. Ignorierte zählen nicht mit. */
const segments = computed(() => {
  const relevant = props.progress.total - props.progress.ignored;
  if (relevant <= 0) return { learned: 0, learning: 0 };
  return {
    learned: (props.progress.learned / relevant) * 100,
    learning: (props.progress.learning / relevant) * 100,
  };
});

const title = computed(
  () =>
    `${props.progress.known} kenne ich · ${props.progress.mastered} im Trainer gelernt · ` +
    `${props.progress.learning} in Arbeit · ${props.progress.new} neu` +
    (props.progress.ignored ? ` · ${props.progress.ignored} ignoriert` : ""),
);
</script>

<template>
  <div :class="['progress-bar', { compact }]" :title="title">
    <div class="segment learned" :style="{ width: `${segments.learned}%` }" />
    <div class="segment learning" :style="{ width: `${segments.learning}%` }" />
  </div>
</template>
