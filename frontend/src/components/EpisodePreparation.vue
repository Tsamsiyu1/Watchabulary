<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type Comprehension, type MediaUnit, type PreparationWord } from "../api/client";
import { learningLanguage, learningMode } from "../settings";
import FuriganaText from "./FuriganaText.vue";
import JlptBadge from "./JlptBadge.vue";
import { t } from "../i18n";

/** Vor dem Schauen oder Lesen: wie viel man schon versteht und welche Wörter am meisten bringen. */
const props = defineProps<{ unit: MediaUnit; kind: "episode" | "movie" | "chapter" }>();
const emit = defineEmits<{ known: [word: PreparationWord] }>();

const data = ref<Comprehension | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
const reading = computed(() => props.kind === "chapter");

async function load() {
  const { id } = props.unit;
  const mode = learningMode.value;
  try {
    const result = await api.getComprehension(id);
    // Inzwischen eine andere Folge oder ein anderer Lernmodus
    if (id !== props.unit.id || mode !== learningMode.value) return;
    data.value = result;
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function markKnown(word: PreparationWord) {
  if (busy.value) return;
  busy.value = true;
  try {
    await api.setProgress(word.kind, word.id, "known");
    // Die Seite lädt darauf die Folge neu, damit auch diese Liste
    emit("known", word);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

// Die Folge wird nach jeder Änderung am Lernstand neu geladen
watch(() => [props.unit, learningMode.value], load, { immediate: true });
</script>

<template>
  <p v-if="error" class="error" role="alert">{{ error }}</p>
  <section v-if="data?.total" class="card preparation">
    <div class="preparation-head">
      <div>
        <h2>{{ reading ? t("You understand {percent}% of the words in this chapter", { percent: data.percent }) : t("You understand {percent}% of the words spoken", { percent: data.percent }) }}</h2>
        <p v-if="data.words.length" class="muted">
          {{ t("{percent}% once you know the word below, the most useful one here.|{percent}% once you know the {n} words below, the most useful ones here.", { percent: data.percentWithWords, n: data.words.length }) }}
        </p>
        <p v-else class="muted">{{ reading ? t("You know every word here. Enjoy reading!") : t("You know every word here. Enjoy watching!") }}</p>
      </div>
      <RouterLink
        v-if="data.words.length"
        :to="{ name: 'review', query: { episode: unit.id, prepare: 'true' } }"
        class="button primary"
      >
        {{ t("Learn these words") }}
      </RouterLink>
    </div>
    <div class="progress-bar" aria-hidden="true">
      <div class="segment learned" :style="{ width: `${(data.understood / data.total) * 100}%` }" />
      <div class="segment gain" :style="{ width: `${data.percentWithWords - data.percent}%` }" />
    </div>
    <ol v-if="data.words.length" class="preparation-words">
      <li v-for="word in data.words" :key="`${word.kind}-${word.id}`">
        <div class="preparation-word">
          <FuriganaText class="word" :text="word.text" :reading="word.text === word.baseForm ? word.reading : null" />
          <span class="muted meaning" :title="word.meanings.join('; ')">{{ word.meanings.slice(0, 2).join("; ") }}</span>
        </div>
        <JlptBadge :level="word.jlpt" />
        <span class="muted count" :title="reading ? t('Times used, all forms together') : t('Times spoken, all forms together')">{{ word.occurrenceCount }}×</span>
        <button type="button" class="button small" :disabled="busy" :aria-label="t('I know {text}', { text: word.text })" :title="t('I already know this word, mark it as learned')" @click="markKnown(word)">
          {{ t("Know it") }}
        </button>
      </li>
    </ol>
    <p class="muted hint">
      {{ t("Every repetition counts. Words you know and words that passed the first steps in the trainer count as understood.") }}
      {{ learningLanguage === "ja" ? t("Particles, names and ignored words are left out.") : t("Articles, pronouns, names and ignored words are left out.") }}
    </p>
  </section>
</template>
