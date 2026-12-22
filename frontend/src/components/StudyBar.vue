<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type ReviewCounts, type VocabularyProgress } from "../api/client";
import { learningMode, newCardsPerDay, refreshDueCounts } from "../settings";

/** Eine ganze Serie oder eine Staffel in den Trainer aufnehmen und nur diese lernen. */
const props = defineProps<{
  label: string;
  /** Name in der Rückfrage, z. B. "Detektiv Conan, Season 2" */
  name: string;
  /** z. B. "series" oder "season", für den Lernen-Knopf */
  kind: string;
  mediaId: number;
  /** Staffel, null = Folgen ohne Staffel, weglassen = ganze Serie */
  season?: number | null;
  progress: VocabularyProgress;
}>();
const emit = defineEmits<{ added: [] }>();

const counts = ref<ReviewCounts | null>(null);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const scope = computed(() => ({ mediaId: props.mediaId, season: props.season }));
const query = computed(() => ({
  series: props.mediaId,
  ...(props.season === undefined ? {} : { season: props.season ?? "none" }),
}));
const due = computed(() => (counts.value ? counts.value.new + counts.value.learning + counts.value.review : 0));
const words = (count: number) =>
  `${count.toLocaleString("en-US")} ${learningMode.value === "form" ? (count === 1 ? "form" : "forms") : count === 1 ? "word" : "words"}`;

async function loadCounts() {
  counts.value = await api.reviewCounts(scope.value).catch(() => null);
}

async function add() {
  const question =
    `Add ${words(props.progress.new)} from ${props.name} to your trainer? ` +
    `You get at most ${newCardsPerDay.value} new ones per day.`;
  if (!window.confirm(question)) return;
  busy.value = true;
  message.value = null;
  error.value = null;
  try {
    const { added } = await api.addMediaToDeck(scope.value);
    message.value = `${words(added)} added to the trainer.`;
    emit("added");
    await refreshDueCounts();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

watch(
  () => [props.mediaId, props.season, learningMode.value],
  () => {
    message.value = null;
    error.value = null;
    loadCounts();
  },
  { immediate: true },
);
// Auch die andere Leiste (Serie bzw. Staffel) kann Wörter aufgenommen haben
watch(() => props.progress, loadCounts);
</script>

<template>
  <div class="deck-bar card">
    <div>
      <strong>{{ label }}</strong>
      <span v-if="counts" class="muted">{{ counts.new }} new · {{ counts.learning + counts.review }} due</span>
      <span v-if="message" class="success-text" role="status">{{ message }}</span>
      <span v-if="error" class="error" role="alert">{{ error }}</span>
    </div>
    <div class="deck-actions">
      <button v-if="progress.new" type="button" :disabled="busy" @click="add">
        {{ busy ? "Adding …" : `Add all ${progress.new.toLocaleString("en-US")} new to trainer` }}
      </button>
      <RouterLink :to="{ name: 'review', query }" class="button primary" :class="{ disabled: !due }">Study this {{ kind }}</RouterLink>
    </div>
  </div>
</template>
