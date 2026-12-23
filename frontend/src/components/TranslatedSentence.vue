<script setup lang="ts">
import { computed } from "vue";

import type { LineTranslation } from "../api/client";
import { nativeLanguage } from "../settings";

/** Übersetzter Satz, in dem das Wort hervorgehoben ist. */
const props = defineProps<{ translation: Pick<LineTranslation, "sentence" | "marks"> }>();

const pieces = computed(() => {
  const { sentence, marks } = props.translation;
  const result: { text: string; marked: boolean }[] = [];
  let position = 0;
  for (const [start, end] of marks) {
    result.push({ text: sentence.slice(position, start), marked: false }, { text: sentence.slice(start, end), marked: true });
    position = end;
  }
  return [...result, { text: sentence.slice(position), marked: false }];
});
</script>

<template>
  <span :lang="nativeLanguage"><component :is="piece.marked ? 'mark' : 'span'" v-for="(piece, i) in pieces" :key="i">{{ piece.text }}</component></span>
</template>
