<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type ReviewCounts, type VocabularyProgress } from "../api/client";
import { learningMode } from "../settings";
import { reviewLabels } from "../stages";
import StudyButton from "./StudyButton.vue";
import { t } from "../i18n";

/** Eine ganze Serie, ein Buch oder eine Staffel lernen und nur deren Karten abfragen. */
const props = defineProps<{
  label: string;
  /** Name für Screenreader, z. B. "Detektiv Conan, Season 2" */
  name: string;
  kind: "series" | "season" | "book";
  mediaId: number;
  /** Staffel, null = Folgen ohne Staffel, weglassen = ganze Serie */
  season?: number | null;
  progress: VocabularyProgress;
  state: "on" | "some" | "off";
  includedBy?: "series" | null;
}>();
defineEmits<{ changed: [] }>();

const counts = ref<ReviewCounts | null>(null);
const scope = computed(() => ({ mediaId: props.mediaId, season: props.season }));
const query = computed(() => ({
  series: props.mediaId,
  ...(props.season === undefined ? {} : { season: props.season ?? "none" }),
}));
const due = computed(() => (counts.value ? counts.value.new + counts.value.learning + counts.value.review : 0));

async function loadCounts() {
  counts.value = await api.reviewCounts(scope.value).catch(() => null);
}

// Der Fortschritt ändert sich auch, wenn in der anderen Leiste (Serie bzw. Staffel) etwas dazukam
watch(() => [props.mediaId, props.season, learningMode.value, props.progress], loadCounts, { immediate: true });
</script>

<template>
  <div class="deck-bar card">
    <div>
      <strong>{{ label }}</strong>
      <span v-if="counts" class="muted">{{ t("{new} new · {due} due", { new: counts.new, due: counts.learning + counts.review }) }}</span>
    </div>
    <div class="deck-actions">
      <StudyButton :target="scope" :name="name" :state="state" :included-by="includedBy" :book="kind === 'book'" @changed="$emit('changed')" />
      <RouterLink v-if="counts?.brushUp" :to="{ name: 'brush-up', query }" class="button">{{ t("Brush up") }}</RouterLink>
      <RouterLink :to="{ name: 'review', query }" class="button primary" :class="{ disabled: !due }">{{ t(reviewLabels[kind]) }}</RouterLink>
    </div>
  </div>
</template>
