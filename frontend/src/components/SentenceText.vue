<script setup lang="ts">
import { computed } from "vue";

import type { ReviewExample } from "../api/client";
import { showFurigana } from "../furigana";
import { learningLanguage } from "../settings";
import FuriganaText from "./FuriganaText.vue";

/** Beispielsatz mit hervorgehobenem Wort, auf Wunsch mit Furigana. Mit `wordOnly` nur das Wort, mit `gap` eine Lücke an seiner Stelle. */
const props = defineProps<{ example: ReviewExample; wordOnly?: boolean; gap?: boolean }>();

interface Piece {
  text: string;
  reading: string | null;
}

function pieces(from: number, to: number): Piece[] {
  const { text, furigana } = props.example;
  const result: Piece[] = [];
  let position = from;
  for (const { start, end, reading } of showFurigana.value ? furigana : []) {
    if (start < position || end > to) continue;
    if (start > position) result.push({ text: text.slice(position, start), reading: null });
    result.push({ text: text.slice(start, end), reading });
    position = end;
  }
  if (position < to) result.push({ text: text.slice(position, to), reading: null });
  return result;
}

const word = computed(() => pieces(props.example.positionStart, props.example.positionEnd));
const before = computed(() => pieces(0, props.example.positionStart));
const after = computed(() => pieces(props.example.positionEnd, props.example.text.length));
</script>

<template>
  <span :lang="learningLanguage"
    ><template v-if="!wordOnly"><FuriganaText v-for="(piece, i) in before" :key="i" v-bind="piece" /></template
    ><mark v-if="gap" aria-label="missing word">＿＿＿</mark
    ><component v-else :is="wordOnly ? 'span' : 'mark'"><FuriganaText v-for="(piece, i) in word" :key="i" v-bind="piece" /></component
    ><template v-if="!wordOnly"><FuriganaText v-for="(piece, i) in after" :key="i" v-bind="piece" /></template
  ></span>
</template>
