<script setup lang="ts">
import { onMounted, ref } from "vue";

import { api, countLabel, isBook, type BookImportResult, type ImportResult } from "../api/client";
import { authConfig } from "../auth";
import BookForm from "./BookForm.vue";
import BookOrbitImport from "./BookOrbitImport.vue";
import ImportForm from "./ImportForm.vue";
import JellyfinImport from "./JellyfinImport.vue";

/** Import in den Server-Einstellungen: aus Jellyfin, aus BookOrbit oder als Datei. */
const titles = ref<string[]>([]);
const imported = ref<ImportResult | null>(null);
const importedBook = ref<BookImportResult | null>(null);
/** null = noch nicht bekannt */
const bookorbit = ref<boolean | null>(null);

async function loadTitles() {
  // Nur Vorschläge für das Titelfeld, der Import geht auch ohne
  titles.value = (await api.listMedia().catch(() => [])).filter((media) => !isBook(media)).map((media) => media.title);
}

function onImported(result: ImportResult) {
  imported.value = result;
  importedBook.value = null;
  // Die Meldung steht oben, das Upload-Formular weiter unten
  window.scrollTo({ top: 0, behavior: "smooth" });
  loadTitles();
}

function onBookImported(result: BookImportResult) {
  importedBook.value = result;
  imported.value = null;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

onMounted(loadTitles);
onMounted(async () => {
  bookorbit.value = (await api.features().catch(() => null))?.bookorbit ?? null;
});
</script>

<template>
  <div class="import-section">
    <p v-if="imported" class="success" role="status">
      Imported {{ imported.subtitleCount }} subtitle {{ imported.subtitleCount === 1 ? "line" : "lines" }}.
      <RouterLink :to="{ name: 'episode', params: { id: imported.mediaUnitId } }">Open vocabulary</RouterLink>
    </p>
    <p v-if="importedBook" class="success" role="status">
      Imported {{ importedBook.title }} ({{ countLabel(importedBook.chapterCount, "chapter") }}, {{ countLabel(importedBook.sentenceCount, "sentence") }}).
      <RouterLink :to="{ name: 'series', params: { id: importedBook.mediaId } }">Open book</RouterLink>
    </p>
    <JellyfinImport v-if="authConfig.jellyfin?.connected" @imported="onImported" @changed="loadTitles" />
    <p v-else-if="authConfig.jellyfin" class="card muted jf-hint">
      Add a Jellyfin API key under <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Connections</RouterLink> to import
      episodes directly from your library.
    </p>
    <p v-else class="card muted jf-hint">
      Set up <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Jellyfin</RouterLink> to import episodes
      directly from your library.
    </p>
    <ImportForm :known-titles="titles" @imported="onImported" />
    <BookOrbitImport v-if="bookorbit" @imported="onBookImported" />
    <p v-else-if="bookorbit === false" class="card muted jf-hint">
      Set up <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">BookOrbit</RouterLink> to import books directly
      from your library.
    </p>
    <BookForm @imported="onBookImported" />
  </div>
</template>
