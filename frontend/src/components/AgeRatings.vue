<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { agesWith } from "../access";
import { api, countLabel, type AdminTitle } from "../api/client";
import { languageName } from "../languages";
import { libraryName } from "../libraries";
import { t, type MessageKey } from "../i18n";

/** Altersfreigaben der Titel. Sie kommen aus Jellyfin oder von TMDB und lassen sich von Hand ändern. */
const titles = ref<AdminTitle[]>([]);
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

/** Die Sprache steht nur dabei, wenn es mehrere gibt */
const mixed = computed(() => new Set(titles.value.map((title) => title.language)).size > 1);
const unrated = computed(() => titles.value.filter((title) => title.ageRating === null).length);
const sources: Record<NonNullable<AdminTitle["ageRatingSource"]>, MessageKey> = { manual: "Set by hand", jellyfin: "From Jellyfin", tmdb: "From TMDB" };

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
    return result.changed ? t("Updated {n} age rating.|Updated {n} age ratings.", { n: result.changed }) : t("No new age ratings found.");
  });

const change = (title: AdminTitle, event: Event) =>
  run(async () => {
    const { value } = event.target as HTMLSelectElement;
    titles.value = await api.setAgeRating(title.id, value === "auto" ? null : Number(value));
    return t("Age rating of {title} saved.", { title: title.title });
  });

const automatic = (title: AdminTitle) =>
  title.ageRatingSource === "manual" ? t("Automatic") : title.ageRating === null ? t("Not rated") : t("Automatic: {age}", { age: title.ageRating });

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
      <h2>{{ t("Age ratings") }}</h2>
      <p class="muted">
        {{ t("Used to limit what a user sees. New titles get their rating from Jellyfin or TMDB. Books have none there, so set it by hand.") }}
      </p>
      <button type="button" :disabled="busy || loading" @click="refresh">{{ busy ? t("Loading …") : t("Load from Jellyfin and TMDB") }}</button>
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
      <p v-else-if="titles.length === 0" class="muted">{{ t("Nothing imported yet.") }}</p>
      <p v-else-if="unrated" class="muted hint">{{ t("{n} title without an age rating.|{n} titles without an age rating.", { n: unrated }) }}</p>
      <ul class="access-titles">
        <li v-for="title in titles" :key="title.id">
          <span class="access-title">
            {{ title.title }}
            <small class="muted">{{ [mixed && languageName(title.language), libraryName(title.library), title.ageRatingSource && t(sources[title.ageRatingSource])].filter(Boolean).join(" · ") }}</small>
          </span>
          <select
            :value="title.ageRatingSource === 'manual' ? String(title.ageRating) : 'auto'"
            :disabled="busy"
            :aria-label="t('Age rating of {title}', { title: title.title })"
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
