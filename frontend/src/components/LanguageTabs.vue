<script setup lang="ts">
import { languageNames, learningLanguages, type LearningLanguage } from "../languages";

/** In den Server-Einstellungen: für welche Lernsprache importiert oder bearbeitet wird. */
const language = defineModel<LearningLanguage>({ required: true });
defineProps<{ label: string }>();
</script>

<template>
  <div class="segmented language-tabs" role="group" :aria-label="label">
    <button v-for="entry in learningLanguages" :key="entry" type="button" :class="{ active: language === entry }" :aria-pressed="language === entry" @click="language = entry">
      {{ languageNames[entry] }}
    </button>
  </div>
</template>
