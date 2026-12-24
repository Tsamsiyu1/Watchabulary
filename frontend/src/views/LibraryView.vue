<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type LibraryMedia } from "../api/client";
import EmptyLibrary from "../components/EmptyLibrary.vue";
import MediaCard from "../components/MediaCard.vue";
import { t } from "../i18n";
import { emptyFilter, filterMedia, kindLabels, kindOf, libraryFilter as filter, mediaKinds } from "../library";
import { learningMode } from "../settings";

/** Alle Serien, Filme und Bücher, zum Suchen und Filtern. */
const media = ref<LibraryMedia[] | null>(null);
const error = ref<string | null>(null);

const kinds = computed(() => mediaKinds.filter((kind) => media.value?.some((entry) => kindOf(entry) === kind)));
const found = computed(() => filterMedia(media.value ?? [], filter.value));
const sections = computed(() =>
  mediaKinds.map((kind) => ({ kind, entries: found.value.filter((entry) => kindOf(entry) === kind) })).filter(({ entries }) => entries.length),
);

async function load() {
  try {
    media.value = await api.listMedia();
    error.value = null;
    // Sonst ließe sich die Auswahl nicht mehr aufheben, etwa nach dem Wechsel der Lernsprache
    if (filter.value.kind !== "all" && !kinds.value.includes(filter.value.kind)) filter.value.kind = "all";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

// Lernmodus gewechselt: Fortschritt neu berechnen
watch(learningMode, load, { immediate: true });
</script>

<template>
  <div class="library">
    <div class="library-head">
      <h1>{{ t("Library") }}</h1>
      <RouterLink v-if="media?.length" :to="{ name: 'next' }" class="button">{{ t("What’s next?") }}</RouterLink>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!media" class="muted">{{ t("Loading …") }}</p>
    <EmptyLibrary v-else-if="!media.length" />

    <template v-if="media?.length">
      <div class="library-filters">
        <input v-model="filter.search" type="search" :placeholder="t('Search title or author')" :aria-label="t('Search title or author')" />
        <div v-if="kinds.length > 1" class="segmented" role="group" :aria-label="t('Show')">
          <button type="button" :class="{ active: filter.kind === 'all' }" :aria-pressed="filter.kind === 'all'" @click="filter.kind = 'all'">{{ t("All") }}</button>
          <button v-for="kind in kinds" :key="kind" type="button" :class="{ active: filter.kind === kind }" :aria-pressed="filter.kind === kind" @click="filter.kind = kind">
            {{ t(kindLabels[kind]) }}
          </button>
        </div>
        <select v-model="filter.studying" :aria-label="t('Filter')">
          <option value="all">{{ t("All titles") }}</option>
          <option value="yes">{{ t("Only what I study") }}</option>
          <option value="no">{{ t("Only what I don’t study") }}</option>
        </select>
        <select v-model="filter.sort" :aria-label="t('Sort')">
          <option value="title">{{ t("By title") }}</option>
          <option value="added">{{ t("Recently added") }}</option>
          <option value="learned">{{ t("Most learned first") }}</option>
        </select>
      </div>

      <div v-if="!found.length" class="card empty">
        <p>{{ t("No titles match.") }}</p>
        <button type="button" @click="filter = emptyFilter()">{{ t("Reset filters") }}</button>
      </div>
      <template v-for="{ kind, entries } in sections" :key="kind">
        <h2 class="section-title">{{ t(kindLabels[kind]) }}</h2>
        <div class="poster-grid">
          <MediaCard v-for="entry in entries" :key="entry.id" :entry="entry" @changed="load" />
        </div>
      </template>
    </template>
  </div>
</template>
