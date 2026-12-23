<script setup lang="ts">
import type { LocationQueryRaw } from "vue-router";

import { t } from "../i18n";

/** Angebot, fertig geübte Wörter zu prüfen */
defineProps<{ words: number; query?: LocationQueryRaw }>();
</script>

<template>
  <div class="exam-offer">
    <strong>{{ t("Ready for an exam?") }}</strong>
    <p class="muted">{{ t("You have finished practising {n} word.|You have finished practising {n} words.", { n: words }) }}</p>
    <RouterLink :to="{ name: 'exam', query }" class="button">{{ t("Start exam") }}</RouterLink>
  </div>
</template>
