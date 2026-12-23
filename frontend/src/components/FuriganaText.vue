<script setup lang="ts">
import { computed } from "vue";

import { learningLanguage } from "../settings";

const props = defineProps<{ text: string; reading: string | null }>();

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

/**
 * Setzt die Lesung nur über den Kanji-Teil: 調べる + しらべる → 調(しら)べる.
 * Gleiche Kana am Anfang und Ende werden abgeschnitten (お客様, 食べる).
 */
const parts = computed(() => {
  const { text, reading } = props;
  if (!reading || reading === text) return { before: text, base: "", ruby: "", after: "" };

  const t = [...text];
  const r = [...reading];
  let start = 0;
  while (start < t.length && start < r.length && KANA.test(t[start]) && t[start] === r[start]) start++;
  let end = 0;
  while (
    end < t.length - start &&
    end < r.length - start &&
    KANA.test(t[t.length - 1 - end]) &&
    t[t.length - 1 - end] === r[r.length - 1 - end]
  ) {
    end++;
  }

  return {
    before: t.slice(0, start).join(""),
    base: t.slice(start, t.length - end).join(""),
    ruby: r.slice(start, r.length - end).join(""),
    after: t.slice(t.length - end).join(""),
  };
});
</script>

<template>
  <span :lang="learningLanguage" class="furigana">{{ parts.before }}<ruby v-if="parts.base">{{ parts.base }}<rt>{{ parts.ruby }}</rt></ruby>{{ parts.after }}</span>
</template>
