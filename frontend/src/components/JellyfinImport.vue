<script setup lang="ts">
import { onMounted, ref } from "vue";

import { api, ApiError, jellyfinImageUrl, type ImportResult, type JellyfinItem } from "../api/client";

const emit = defineEmits<{ imported: [ImportResult]; changed: [] }>();

const search = ref("");
const results = ref<JellyfinItem[]>([]);
const series = ref<JellyfinItem | null>(null);
const episodes = ref<JellyfinItem[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
/** Item-ID → Status beim Importieren ("läuft", Fehlermeldung oder "ok") */
const progress = ref<Record<string, string>>({});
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
  episodes.value = (await run(() => api.jellyfinEpisodes(item.id))) ?? [];
}

/**
 * Importiert eine Folge: nimmt die erste japanische Text-Untertitelspur.
 * Gibt es keine, wird die Folge übersprungen.
 */
async function importItem(item: JellyfinItem, replace = false): Promise<ImportResult | null> {
  progress.value = { ...progress.value, [item.id]: "läuft" };
  try {
    const sources = await api.jellyfinSources(item.id);
    const source = sources[0];
    const track = source?.subtitles.find((t) => t.textBased && /^(ja|jpn)/i.test(t.language ?? ""));
    if (!source || !track) {
      progress.value = { ...progress.value, [item.id]: "keine japanischen Text-Untertitel" };
      return null;
    }
    const result = await api.jellyfinImport({ itemId: item.id, mediaSourceId: source.id, subtitleIndex: track.index, replace });
    progress.value = { ...progress.value, [item.id]: "ok" };
    item.mediaUnitId = result.mediaUnitId;
    return result;
  } catch (e) {
    const message = e instanceof ApiError && e.status === 409 ? "schon importiert" : e instanceof Error ? e.message : String(e);
    progress.value = { ...progress.value, [item.id]: message };
    return null;
  }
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
</script>

<template>
  <section class="card jellyfin-import">
    <h2>Aus Jellyfin importieren</h2>

    <template v-if="!series">
      <input v-model="search" type="search" placeholder="Serie oder Film suchen" @input="onSearchInput" />
      <p v-if="loading" class="muted">Lädt …</p>
      <ul class="jf-results">
        <li v-for="item in results" :key="item.id">
          <button type="button" class="jf-item" @click="open(item)">
            <img v-if="item.hasImage" :src="jellyfinImageUrl(item.id)" alt="" loading="lazy" />
            <span v-else class="jf-placeholder" />
            <span>
              <strong>{{ item.name }}</strong>
              <span class="muted">{{ item.type === "Movie" ? "Film" : "Serie" }}<template v-if="item.year"> · {{ item.year }}</template></span>
              <span v-if="progress[item.id]" class="muted">{{ progress[item.id] === "ok" ? "importiert" : progress[item.id] }}</span>
            </span>
          </button>
        </li>
      </ul>
      <p v-if="!loading && results.length === 0" class="muted">Nichts gefunden.</p>
    </template>

    <template v-else>
      <button type="button" class="link back-link" @click="series = null">← Suche</button>
      <h3>{{ series.name }}</h3>
      <button type="button" class="primary" :disabled="loading" @click="importAll">Alle neuen Folgen importieren</button>
      <ul class="jf-episodes">
        <li v-for="episode in episodes" :key="episode.id">
          <span class="jf-episode-label">{{ episodeLabel(episode) }}</span>
          <span class="jf-episode-name">{{ episode.name }}</span>
          <RouterLink v-if="episode.mediaUnitId" :to="{ name: 'episode', params: { id: episode.mediaUnitId } }">öffnen</RouterLink>
          <span v-else-if="progress[episode.id] === 'läuft'" class="muted">läuft …</span>
          <button v-else type="button" @click="importOne(episode)">Importieren</button>
          <span v-if="progress[episode.id] && !['läuft', 'ok'].includes(progress[episode.id])" class="jf-episode-error">
            {{ progress[episode.id] }}
          </span>
        </li>
      </ul>
    </template>

    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>
