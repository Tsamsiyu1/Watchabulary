<script setup lang="ts">
import { currentUser } from "../auth";
import { t } from "../i18n";

/** Solange es noch keine Titel gibt */
</script>

<template>
  <div class="card empty">
    <p>{{ currentUser?.isAdmin ? t("Nothing imported yet.") : t("There is nothing here for you yet. An admin can import titles or share them with you.") }}</p>
    <RouterLink v-if="currentUser?.isAdmin" :to="{ name: 'settings', params: { section: 'import' } }" class="button primary">
      {{ t("Import series, movies or books") }}
    </RouterLink>
    <p v-else class="muted">{{ t("An admin can import series, movies and books.") }}</p>
  </div>
</template>
