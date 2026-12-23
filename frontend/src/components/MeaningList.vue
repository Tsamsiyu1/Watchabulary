<script setup lang="ts">
import { computed } from "vue";
import { t } from "../i18n";

/** Bedeutungen aus dem Wörterbuch. Die im Satz passenden sind hervorgehoben, auch wenn sie weiter hinten stehen. */
const props = defineProps<{ meanings: string[]; fits: string[] | null }>();

const SHOWN = 5;
const entries = computed(() =>
  props.meanings
    .map((text, i) => ({ text, number: i + 1, fits: props.fits?.includes(text) ?? false }))
    .filter((entry) => entry.number <= SHOWN || entry.fits),
);
</script>

<template>
  <ol class="flash-meanings">
    <li v-for="entry in entries" :key="entry.number" :value="entry.number" :class="{ fits: entry.fits }">
      {{ entry.text }} <span v-if="entry.fits" class="fits-note">{{ t("fits here") }}</span>
    </li>
  </ol>
  <p v-if="fits && !fits.length" class="muted hint">{{ t("The dictionary does not list it like this. The word may mean something else here, or DeepL translated more freely.") }}</p>
</template>
