<script setup lang="ts">
import { computed } from "vue";

import type { VocabularyProgress } from "../api/client";

const props = defineProps<{ progress: VocabularyProgress; compact?: boolean }>();

/** Breiten der Abschnitte: gelernt (blau), schon abgefragt (gelb), ausgewählt (orange), Rest grau. Ignorierte zählen nicht mit. */
const segments = computed(() => {
  const relevant = props.progress.total - props.progress.ignored;
  if (relevant <= 0) return { learned: 0, learning: 0, planned: 0 };
  return {
    learned: (props.progress.learned / relevant) * 100,
    learning: (props.progress.learning / relevant) * 100,
    planned: (props.progress.planned / relevant) * 100,
  };
});

const title = computed(
  () =>
    `${props.progress.known} known · ${props.progress.mastered} learned in trainer · ` +
    `${props.progress.learning} currently learning · ${props.progress.planned} in progress · ${props.progress.new} new` +
    (props.progress.ignored ? ` · ${props.progress.ignored} ignored` : ""),
);
</script>

<template>
  <div :class="['progress-bar', { compact }]" :title="title">
    <div class="segment learned" :style="{ width: `${segments.learned}%` }" />
    <div class="segment learning" :style="{ width: `${segments.learning}%` }" />
    <div class="segment planned" :style="{ width: `${segments.planned}%` }" />
  </div>
</template>
