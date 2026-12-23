<script setup lang="ts">
import { ref, watch } from "vue";

import { api, type ReviewExample, type SentenceMeaning } from "../api/client";
import { learningLanguage, nativeLanguage } from "../settings";
import TranslatedSentence from "./TranslatedSentence.vue";

/** Heißt das Wort in den Beispielsätzen Verschiedenes, stehen hier die Bedeutungen mit ihren Sätzen, sonst der Slot. */
const props = defineProps<{ examples: ReviewExample[]; canTranslate: boolean }>();

const groups = ref<SentenceMeaning[]>([]);
watch(
  () => [props.examples, props.canTranslate] as const,
  async ([examples, canTranslate]) => {
    groups.value = [];
    if (!canTranslate || !examples.length) return;
    // Erst alle Beispiele der Karte übersetzen, danach kennt der Server ihre Bedeutungen. Ohne DeepL-Antwort fehlt nur dieser Satz.
    await Promise.allSettled(examples.map((example) => api.translateLine(example)));
    const found = await api.sentenceMeanings(examples[0]).catch(() => []);
    if (props.examples === examples) groups.value = found;
  },
  { immediate: true },
);
</script>

<template>
  <section v-if="groups.length > 1" class="sentence-meanings">
    <p class="muted">Different meanings in your sentences</p>
    <ul>
      <li v-for="group in groups" :key="group.meaning">
        <p>
          <strong :lang="nativeLanguage">{{ group.meaning }}</strong>
          <span class="muted"> · {{ group.count }} {{ group.count === 1 ? "sentence" : "sentences" }}</span>
        </p>
        <p v-for="example in group.examples" :key="example.text" class="sentence-meaning">
          <span :lang="learningLanguage"
            >{{ example.text.slice(0, example.positionStart) }}<mark>{{ example.text.slice(example.positionStart, example.positionEnd) }}</mark
            >{{ example.text.slice(example.positionEnd) }}</span
          >
          <TranslatedSentence class="muted" :translation="example" />
        </p>
      </li>
    </ul>
  </section>
  <slot v-else />
</template>
