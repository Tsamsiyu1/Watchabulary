<script setup lang="ts">
import { computed } from "vue";

import { fill, template, type MessageKey, type Values } from "../i18n";

/** Übersetzter Satz mit Links oder Hervorhebungen darin: Für jeden Platzhalter ohne Wert gibt es einen Slot dieses Namens. */
const props = defineProps<{ text: MessageKey; values?: Values }>();
defineSlots<Record<string, () => unknown>>();

/** Abwechselnd Text und Name eines Slots. Werte kommen erst danach hinein, sonst könnte einer davon einen Slot nennen. */
const pieces = computed(() => {
  const values = props.values ?? {};
  const parts = template(props.text, values).split(/\{(\w+)\}/);
  return parts.map((part, i) => (i % 2 === 0 ? { text: part } : part in values ? { text: fill(`{${part}}`, values) } : { slot: part }));
});
</script>

<template>
  <template v-for="(piece, i) in pieces" :key="i"><slot v-if="piece.slot" :name="piece.slot" /><template v-else>{{ piece.text }}</template></template>
</template>
