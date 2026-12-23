<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { agesWith, libraryName } from "../access";
import { api, countLabel, type AdminTitle } from "../api/client";
import { languageNames } from "../languages";

/** Altersfreigaben der Titel. Sie kommen aus Jellyfin oder von TMDB und lassen sich von Hand ändern. */
const titles = ref<AdminTitle[]>([]);
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

/** Die Sprache steht nur dabei, wenn es mehrere gibt */
const mixed = computed(() => new Set(titles.value.map((title) => title.language)).size > 1);
const unrated = computed(() => titles.value.filter((title) => title.ageRating === null).length);
const sources = { manual: "Set by hand", jellyfin: "From Jellyfin", tmdb: "From TMDB" };

async function run(action: () => Promise<string | null>) {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    message.value = await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    // Was vor dem Fehler geladen wurde, zählt trotzdem. Setzt auch die Auswahl zurück.
    titles.value = await api.listTitles().catch(() => titles.value);
  } finally {
    busy.value = false;
  }
}

const refresh = () =>
  run(async () => {
    const result = await api.refreshAgeRatings();
    titles.value = result.titles;
    return result.changed ? `Updated ${countLabel(result.changed, "age rating")}.` : "No new age ratings found.";
  });

const change = (title: AdminTitle, event: Event) =>
  run(async () => {
    const { value } = event.target as HTMLSelectElement;
    titles.value = await api.setAgeRating(title.id, value === "auto" ? null : Number(value));
    return `Age rating of ${title.title} saved.`;
  });

const automatic = (title: AdminTitle) =>
  title.ageRatingSource === "manual" ? "Automatic" : title.ageRating === null ? "Not rated" : `Automatic: ${title.ageRating}`;

onMounted(async () => {
  await run(async () => {
    titles.value = await api.listTitles();
    return null;
  });
  loading.value = false;
});
</script>

<template>
  <div class="import-section">
    <p v-if="message" class="success" role="status">{{ message }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <section class="card">
      <h2>Age ratings</h2>
      <p class="muted">
        Used to limit what a user sees. New titles get their rating from Jellyfin or TMDB. Books have none there, so set it by hand.
      </p>
      <button type="button" :disabled="busy || loading" @click="refresh">{{ busy ? "Loading …" : "Load from Jellyfin and TMDB" }}</button>
      <p v-if="loading" class="muted">Loading …</p>
      <p v-else-if="titles.length === 0" class="muted">Nothing imported yet.</p>
      <p v-else-if="unrated" class="muted hint">{{ countLabel(unrated, "title") }} without an age rating.</p>
      <ul class="access-titles">
        <li v-for="title in titles" :key="title.id">
          <span class="access-title">
            {{ title.title }}
            <small class="muted">{{ [mixed && languageNames[title.language], libraryName(title.type), title.ageRatingSource && sources[title.ageRatingSource]].filter(Boolean).join(" · ") }}</small>
          </span>
          <select
            :value="title.ageRatingSource === 'manual' ? String(title.ageRating) : 'auto'"
            :disabled="busy"
            :aria-label="`Age rating of ${title.title}`"
            @change="change(title, $event)"
          >
            <option value="auto">{{ automatic(title) }}</option>
            <option v-for="age in agesWith(title.ageRatingSource === 'manual' ? title.ageRating : null)" :key="age" :value="String(age)">{{ age }}</option>
          </select>
        </li>
      </ul>
    </section>
  </div>
</template>
