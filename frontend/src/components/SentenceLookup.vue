<script setup lang="ts">
import { ref, watch } from "vue";

import { api, type LineTranslation, type ReviewExample, type SentenceWord } from "../api/client";
import { nativeLanguage } from "../settings";
import FuriganaText from "./FuriganaText.vue";
import KanjiLinks from "./KanjiLinks.vue";
import MeaningList from "./MeaningList.vue";
import SentenceText from "./SentenceText.vue";

/** Beispielsatz, in dem man jedes Wort anklicken kann. Was es bedeutet, steht dann direkt darunter. */
const props = defineProps<{
  example: ReviewExample;
  /** DeepL ist eingerichtet: auch zeigen, was das Wort in diesem Satz heißt */
  canTranslate: boolean;
}>();

const words = ref<SentenceWord[]>([]);
const selected = ref<SentenceWord | null>(null);
const translation = ref<LineTranslation | null>(null);
const error = ref<string | null>(null);

watch(
  () => props.example.subtitleId,
  async (id) => {
    words.value = [];
    selected.value = null;
    error.value = null;
    try {
      const found = await api.sentenceWords(id);
      if (props.example.subtitleId === id) words.value = found;
    } catch (e) {
      if (props.example.subtitleId === id) error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true },
);

/** Noch einmal auf dasselbe Wort schließt es wieder. */
async function select(word: SentenceWord) {
  translation.value = null;
  selected.value = selected.value === word ? null : word;
  // Einzelne Partikel und Artikel lassen sich nicht sinnvoll übersetzen
  if (!selected.value || !props.canTranslate || word.functionWord) return;
  const { subtitleId } = props.example;
  // Die Übersetzung ist eine Zugabe, ohne sie bleiben die Bedeutungen aus dem Wörterbuch
  const result = await api.translateLine({ subtitleId, positionStart: word.start, positionEnd: word.end }).catch(() => null);
  if (selected.value === word) translation.value = result;
}
</script>

<template>
  <div>
    <SentenceText :example="example" :words="words" :selected="selected" @select="select" />
    <div v-if="selected" class="word-info" aria-live="polite">
      <p class="word-info-head">
        <FuriganaText class="word-info-word" :text="selected.baseForm" :reading="selected.reading" />
        <span v-if="selected.grammar" class="muted">{{ selected.grammar }}</span>
        <button type="button" class="word-info-close" aria-label="Close" @click="selected = null">×</button>
      </p>
      <p v-if="translation" :lang="nativeLanguage"><span class="muted">In this sentence</span> <strong>{{ translation.word }}</strong></p>
      <MeaningList v-if="selected.meanings.length" :meanings="selected.meanings" :fits="translation?.fits ?? null" />
      <p v-else-if="!translation" class="muted">No meaning in the dictionary.</p>
      <p v-if="selected.baseMeanings.length" class="muted">Base form: {{ selected.baseMeanings.slice(0, 3).join("; ") }}</p>
      <KanjiLinks :text="selected.baseForm" />
    </div>
    <p v-if="error" class="muted hint">Could not load the words of this sentence: {{ error }}</p>
  </div>
</template>
