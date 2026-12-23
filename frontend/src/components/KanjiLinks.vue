<script setup lang="ts">
import { computed } from "vue";

import { kanjiIn, openKanji } from "../kanji";
import { learningLanguage } from "../settings";
import { t } from "../i18n";

/** Knöpfe für die Kanji eines Worts, nur beim Japanischlernen. `except` lässt das gerade gezeigte weg. */
const props = defineProps<{ text: string; except?: string }>();

const characters = computed(() => (learningLanguage.value === "ja" ? kanjiIn(props.text).filter((character) => character !== props.except) : []));
</script>

<template>
  <span v-if="characters.length" class="kanji-links">
    <span v-if="!except" class="muted">{{ t("Kanji") }}</span>
    <button v-for="character in characters" :key="character" type="button" lang="ja" :title="t('Show the kanji {character}', { character })" :aria-label="t('Kanji {character}', { character })" @click="openKanji(character)">
      {{ character }}
    </button>
  </span>
</template>
