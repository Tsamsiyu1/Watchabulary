<script setup lang="ts">
import { computed } from "vue";

import type { VocabularyProgress, WordPositions } from "../api/client";
import { placeStages, sectionsImage } from "../positions";
import { t } from "../i18n";

/** Mit `positions` liegen die Farben dort, wo die Wörter in der Folge vorkommen, sonst füllt sich der Balken von links. */
const props = defineProps<{ progress: VocabularyProgress; positions?: WordPositions | null; compact?: boolean }>();

const image = computed(() => (props.positions ? sectionsImage(placeStages(props.progress, props.positions)) : null));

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

const title = computed(() => {
  const { learned, learning, planned, new: open, ignored } = props.progress;
  const text = t("{learned} learned · {learning} currently learning · {planned} in progress · {new} new", { learned, learning, planned, new: open });
  return ignored ? `${text} · ${t("{ignored} ignored", { ignored })}` : text;
});
</script>

<template>
  <div v-if="image" :class="['progress-bar', { compact }]" :style="{ backgroundImage: image }" :title="title" />
  <div v-else :class="['progress-bar', { compact }]" :title="title">
    <div class="segment learned" :style="{ width: `${segments.learned}%` }" />
    <div class="segment learning" :style="{ width: `${segments.learning}%` }" />
    <div class="segment planned" :style="{ width: `${segments.planned}%` }" />
  </div>
</template>
