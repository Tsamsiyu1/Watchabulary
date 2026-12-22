<script setup lang="ts">
import { onMounted, ref } from "vue";

import { api, type ImportResult } from "../api/client";
import { authConfig } from "../auth";
import ImportForm from "./ImportForm.vue";
import JellyfinImport from "./JellyfinImport.vue";

/** Import in den Server-Einstellungen: aus Jellyfin oder als Datei. */
const titles = ref<string[]>([]);
const imported = ref<ImportResult | null>(null);

async function loadTitles() {
  // Nur Vorschläge für das Titelfeld, der Import geht auch ohne
  titles.value = (await api.listMedia().catch(() => [])).map((media) => media.title);
}

function onImported(result: ImportResult) {
  imported.value = result;
  // Die Meldung steht oben, das Upload-Formular weiter unten
  window.scrollTo({ top: 0, behavior: "smooth" });
  loadTitles();
}

onMounted(loadTitles);
</script>

<template>
  <div class="import-section">
    <p v-if="imported" class="success" role="status">
      Imported {{ imported.subtitleCount }} subtitle {{ imported.subtitleCount === 1 ? "line" : "lines" }}.
      <RouterLink :to="{ name: 'episode', params: { id: imported.mediaUnitId } }">Open vocabulary</RouterLink>
    </p>
    <JellyfinImport v-if="authConfig.jellyfin?.connected" @imported="onImported" @changed="loadTitles" />
    <p v-else-if="authConfig.jellyfin" class="card muted jf-hint">
      Sign in to Jellyfin under <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Connections</RouterLink> to import
      episodes directly from your library.
    </p>
    <p v-else class="card muted jf-hint">
      Set up <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Jellyfin</RouterLink> to import episodes
      directly from your library.
    </p>
    <ImportForm :known-titles="titles" @imported="onImported" />
  </div>
</template>
