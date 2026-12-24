<script setup lang="ts">
import { ref, watch } from "vue";

import { api, type ReviewExample, type SentenceWord } from "../api/client";
import SentenceText from "./SentenceText.vue";
import WordInfo from "./WordInfo.vue";
import { t } from "../i18n";

/** Beispielsatz, in dem man jedes Wort anklicken kann. Was es bedeutet, steht dann direkt darunter. */
const props = defineProps<{
  example: ReviewExample;
  /** DeepL ist eingerichtet: auch zeigen, was das Wort in diesem Satz heißt */
  canTranslate: boolean;
  /** Element (Selektor), in dem die Erklärung zum Wort erscheint, wenn beim Satz selbst kein Platz ist */
  infoTo?: string;
}>();

const words = ref<SentenceWord[]>([]);
const selected = ref<SentenceWord | null>(null);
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
function select(word: SentenceWord) {
  selected.value = selected.value === word ? null : word;
}
</script>

<template>
  <div>
    <SentenceText :example="example" :words="words" :selected="selected" @select="select" />
    <Teleport :to="infoTo ?? 'body'" :disabled="!infoTo" defer>
      <WordInfo v-if="selected" :word="selected" :subtitle-id="example.subtitleId" :can-translate="canTranslate" @close="selected = null" />
      <p v-if="error" class="muted hint">{{ t("Could not load the words of this sentence: {error}", { error }) }}</p>
    </Teleport>
  </div>
</template>
