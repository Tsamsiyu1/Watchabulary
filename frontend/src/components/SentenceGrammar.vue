<script setup lang="ts">
import { ref, watch } from "vue";

import { api, type SentencePattern } from "../api/client";
import { learningLanguage, nativeLanguage } from "../settings";
import { t } from "../i18n";

/** Grammatik im Satz der Karte: je Muster eine Zeile, aufgeklappt mit Erklärung. Ohne Treffer steht hier nichts. */
const props = defineProps<{ subtitleId: number }>();

const patterns = ref<SentencePattern[]>([]);

watch(
  () => props.subtitleId,
  async (id) => {
    patterns.value = [];
    // Die Erklärungen sind eine Zugabe, ohne sie bleibt die Karte, wie sie ist
    const found = await api.sentenceGrammar(id).catch(() => []);
    if (props.subtitleId === id) patterns.value = found;
  },
  { immediate: true },
);

/** Nach einem Mausklick soll die Leertaste wieder die Karte bewerten statt die Zeile zu schließen */
function onClick(event: MouseEvent) {
  if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
}
</script>

<template>
  <section v-if="patterns.length" class="sentence-grammar">
    <p class="muted">{{ t("Grammar in this sentence") }}</p>
    <details v-for="pattern in patterns" :key="`${subtitleId}-${pattern.id}`">
      <summary @click="onClick" @keydown.enter.stop @keydown.space.stop>
        <strong :lang="learningLanguage">{{ pattern.label }}</strong>
        <span :lang="nativeLanguage">{{ pattern.meaning }}</span>
      </summary>
      <p>
        <span class="muted">{{ t("In the sentence:") }}</span> <span :lang="learningLanguage">{{ pattern.text }}</span>
      </p>
      <p :lang="nativeLanguage">{{ pattern.explanation }}</p>
    </details>
  </section>
</template>
