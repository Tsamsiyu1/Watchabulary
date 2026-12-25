<script setup lang="ts">
import { ref, watch } from "vue";

import { api, type LineTranslation, type SentenceWord } from "../api/client";
import { nativeLanguage } from "../settings";
import FuriganaText from "./FuriganaText.vue";
import KanjiLinks from "./KanjiLinks.vue";
import MeaningList from "./MeaningList.vue";
import { grammarText, t } from "../i18n";

/** Was ein angeklicktes Wort bedeutet. Im Slot stehen Knöpfe dazu. */
const props = defineProps<{
  word: SentenceWord;
  subtitleId: number;
  /** DeepL ist eingerichtet: auch zeigen, was das Wort in diesem Satz heißt */
  canTranslate: boolean;
}>();
defineEmits<{ close: [] }>();

const translation = ref<LineTranslation | null>(null);

watch(
  // Ändert sich nur der Lernstand, bleibt die Übersetzung stehen
  () => `${props.subtitleId}:${props.word.start}`,
  async (place) => {
    const { word, subtitleId } = props;
    translation.value = null;
    // Einzelne Partikel und Artikel lassen sich nicht sinnvoll übersetzen
    if (!props.canTranslate || word.functionWord) return;
    // Die Übersetzung ist eine Zugabe, ohne sie bleiben die Bedeutungen aus dem Wörterbuch
    const result = await api.translateLine({ subtitleId, positionStart: word.start, positionEnd: word.end }).catch(() => null);
    if (place === `${props.subtitleId}:${props.word.start}`) translation.value = result;
  },
  { immediate: true },
);
</script>

<template>
  <div class="word-info" aria-live="polite">
    <p class="word-info-head">
      <FuriganaText class="word-info-word" :text="word.baseForm" :reading="word.reading" />
      <span v-if="word.grammar" class="muted">{{ grammarText(word.grammar) }}</span>
      <button type="button" class="word-info-close" :aria-label="t('Close')" @click="$emit('close')">×</button>
    </p>
    <p v-if="translation?.word" :lang="nativeLanguage"><span class="muted">{{ t("In this sentence") }}</span> <strong>{{ translation.word }}</strong></p>
    <MeaningList v-if="word.meanings.length" :meanings="word.meanings" :fits="translation?.fits ?? null" />
    <p v-else-if="!translation?.word" class="muted">{{ t("No meaning in the dictionary.") }}</p>
    <p v-if="word.baseMeanings.length" class="muted">{{ t("Base form") }}: {{ word.baseMeanings.slice(0, 3).join("; ") }}</p>
    <KanjiLinks :text="word.baseForm" />
    <slot />
  </div>
</template>
