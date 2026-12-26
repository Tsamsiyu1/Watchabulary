<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import { api, ApiError, jellyfinImageUrl, type AdminLibrary, type ImportResult, type JellyfinItem, type Media } from "../api/client";
import { languageName, type LearningLanguage } from "../languages";
import { libraryName, useTargetLibrary } from "../libraries";
import LibrarySelect from "./LibrarySelect.vue";
import SubtitleSearch from "./SubtitleSearch.vue";
import { t } from "../i18n";

const props = defineProps<{ language: LearningLanguage; libraries: AdminLibrary[]; /** Vorhandene Serien und Filme in dieser Sprache */ known: Omit<Media, "progress">[] }>();
const emit = defineEmits<{ imported: [ImportResult]; changed: [] }>();

const search = ref("");
const results = ref<JellyfinItem[]>([]);
const series = ref<JellyfinItem | null>(null);
const episodes = ref<JellyfinItem[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const seriesLibrary = useTargetLibrary(() => props.libraries, () => (props.language === "ja" ? "anime" : "series"));
const movieLibrary = useTargetLibrary(() => props.libraries, () => "movie");
const targetOf = (item: JellyfinItem) => (item.type === "Movie" ? movieLibrary.value : seriesLibrary.value);
/** Der Titel in Watchabulary, falls von der offenen Serie schon etwas importiert ist. Neue Folgen kommen dazu. */
const existing = computed(() => {
  const units = new Set(episodes.value.map((episode) => episode.mediaUnitId));
  return props.known.find((entry) => entry.units.some((unit) => units.has(unit.id)));
});
/** Item-ID → Status beim Importieren ("running", Fehlermeldung oder "ok") */
const progress = ref<Record<string, string>>({});
/** Folgen und Filme ohne Text-Untertitel in der Sprache, dafür gibt es die Suche im Netz */
const missing = ref<Record<string, boolean>>({});
/** Item, für das die Untertitelsuche offen ist */
const searchFor = ref<string | null>(null);
let searchTimer: ReturnType<typeof setTimeout> | undefined;

async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
  error.value = null;
  loading.value = true;
  try {
    return await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function find() {
  series.value = null;
  results.value = (await run(() => api.jellyfinLibrary(search.value))) ?? [];
}

function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(find, 300);
}

async function open(item: JellyfinItem) {
  if (item.type === "Movie") {
    await importItem(item);
    return;
  }
  series.value = item;
  episodes.value = (await run(() => api.jellyfinEpisodes(item.id, props.language))) ?? [];
}

/**
 * Importiert eine Folge: nimmt die erste Text-Untertitelspur in der Sprache, sonst
 * Spuren ohne Sprachangabe (der Server prüft, was sie enthalten).
 * Gibt es keine, wird die Folge übersprungen und die Untertitelsuche angeboten.
 */
async function importItem(item: JellyfinItem, replace = false): Promise<ImportResult | null> {
  progress.value = { ...progress.value, [item.id]: "running" };
  try {
    const sources = await api.jellyfinSources(item.id, props.language);
    const candidates = sources
      .flatMap((source) => source.subtitles.map((track) => ({ mediaSourceId: source.id, track })))
      .filter(({ track }) => track.textBased && track.inLanguage !== false)
      .sort((a, b) => Number(b.track.inLanguage === true) - Number(a.track.inLanguage === true));
    for (const { mediaSourceId, track } of candidates) {
      try {
        const result = await api.jellyfinImport({ itemId: item.id, mediaSourceId, subtitleIndex: track.index, replace, language: props.language, libraryId: targetOf(item) });
        progress.value = { ...progress.value, [item.id]: "ok" };
        missing.value = { ...missing.value, [item.id]: false };
        item.mediaUnitId = result.mediaUnitId;
        return result;
      } catch (e) {
        // 422: kein Text in der Sprache in dieser Spur, nächste versuchen
        if (!(e instanceof ApiError && e.status === 422)) throw e;
      }
    }
    progress.value = { ...progress.value, [item.id]: t("no {language} text subtitles", { language: languageName(props.language) }) };
    missing.value = { ...missing.value, [item.id]: true };
    return null;
  } catch (e) {
    const message = e instanceof ApiError && e.status === 409 ? t("already imported") : e instanceof Error ? e.message : String(e);
    progress.value = { ...progress.value, [item.id]: message };
    return null;
  }
}

function onSubtitleImported(item: JellyfinItem, result: ImportResult) {
  progress.value = { ...progress.value, [item.id]: "ok" };
  missing.value = { ...missing.value, [item.id]: false };
  item.mediaUnitId = result.mediaUnitId;
  searchFor.value = null;
  // Bleibt in der Liste, damit man weitere Folgen suchen kann
  emit("changed");
}

async function importOne(item: JellyfinItem) {
  const result = await importItem(item);
  if (result) emit("imported", result);
}

/** Alle noch nicht importierten Folgen nacheinander importieren. */
async function importAll() {
  for (const episode of episodes.value) {
    if (episode.mediaUnitId) continue;
    await importItem(episode);
  }
  episodes.value = [...episodes.value];
  emit("changed");
}

const episodeLabel = (e: JellyfinItem) =>
  e.season != null && e.episode != null ? `S${e.season}E${String(e.episode).padStart(2, "0")}` : (e.episode ?? "");

onMounted(find);
// Was importiert ist und was fehlt, gilt je Sprache
watch(
  () => props.language,
  () => {
    progress.value = {};
    missing.value = {};
    searchFor.value = null;
    if (series.value) open(series.value);
  },
);
</script>

<template>
  <section class="card jellyfin-import">
    <h2>{{ t("Import from Jellyfin") }}</h2>

    <template v-if="!series">
      <div class="import-target">
        <LibrarySelect v-model="seriesLibrary" :libraries="libraries" :label="t('Library for new series')" />
        <LibrarySelect v-model="movieLibrary" :libraries="libraries" :label="t('Library for new movies')" />
      </div>
      <input v-model="search" type="search" :placeholder="t('Search series or movie')" @input="onSearchInput" />
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
      <ul class="jf-results">
        <li v-for="item in results" :key="item.id">
          <button type="button" class="jf-item" @click="open(item)">
            <img v-if="item.hasImage" :src="jellyfinImageUrl(item.id)" alt="" loading="lazy" />
            <span v-else class="jf-placeholder" />
            <span>
              <strong>{{ item.name }}</strong>
              <span class="muted">{{ item.type === "Movie" ? t("Movie") : t("Series") }}<template v-if="item.year"> · {{ item.year }}</template></span>
              <span v-if="progress[item.id]" class="muted">{{ progress[item.id] === "ok" ? "imported" : progress[item.id] }}</span>
            </span>
          </button>
          <button v-if="missing[item.id] && searchFor !== item.id" type="button" class="link" @click="searchFor = item.id">
            {{ t("Search subtitles") }}
          </button>
          <SubtitleSearch
            v-if="searchFor === item.id"
            :item-id="item.id"
            :library-id="targetOf(item)"
            :language="language"
            @imported="onSubtitleImported(item, $event)"
            @close="searchFor = null"
          />
        </li>
      </ul>
      <p v-if="!loading && results.length === 0" class="muted">{{ t("Nothing found.") }}</p>
    </template>

    <template v-else>
      <button type="button" class="link back-link" @click="series = null">← {{ t("Search") }}</button>
      <h3>{{ series.name }}</h3>
      <p v-if="existing" class="muted hint">{{ t("New episodes go to the existing title in “{library}”.", { library: libraryName(existing.library) }) }}</p>
      <div v-else class="import-target">
        <LibrarySelect v-model="seriesLibrary" :libraries="libraries" :label="t('Library')" />
      </div>
      <button type="button" class="primary" :disabled="loading" @click="importAll">{{ t("Import all new episodes") }}</button>
      <ul class="jf-episodes">
        <li v-for="episode in episodes" :key="episode.id">
          <span class="jf-episode-label">{{ episodeLabel(episode) }}</span>
          <span class="jf-episode-name">{{ episode.name }}</span>
          <RouterLink v-if="episode.mediaUnitId" :to="{ name: 'episode', params: { id: episode.mediaUnitId } }">{{ t("open") }}</RouterLink>
          <span v-else-if="progress[episode.id] === 'running'" class="muted">{{ t("running …") }}</span>
          <button v-else type="button" @click="importOne(episode)">{{ t("Import") }}</button>
          <span v-if="progress[episode.id] && !['running', 'ok'].includes(progress[episode.id])" class="jf-episode-error">
            {{ progress[episode.id] }}
            <button v-if="missing[episode.id] && searchFor !== episode.id" type="button" class="link" @click="searchFor = episode.id">
              {{ t("Search subtitles") }}
            </button>
          </span>
          <SubtitleSearch
            v-if="searchFor === episode.id"
            :item-id="episode.id"
            :library-id="targetOf(episode)"
            :language="language"
            @imported="onSubtitleImported(episode, $event)"
            @close="searchFor = null"
          />
        </li>
      </ul>
    </template>

    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>
