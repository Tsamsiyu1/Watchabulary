<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, countLabel, isBook, type BookImportResult, type ImportResult, type Media } from "../api/client";
import { authConfig } from "../auth";
import { languageNames, type LearningLanguage } from "../languages";
import { adminLanguage, hasLearningLanguage, languagesChosen, learningLanguage, refreshLanguages } from "../settings";
import AutoImport from "./AutoImport.vue";
import BookForm from "./BookForm.vue";
import BookOrbitImport from "./BookOrbitImport.vue";
import ImportForm from "./ImportForm.vue";
import JellyfinImport from "./JellyfinImport.vue";
import LanguageTabs from "./LanguageTabs.vue";

/** Import in den Server-Einstellungen: aus Jellyfin, aus BookOrbit oder als Datei. */
const language = ref<LearningLanguage>(adminLanguage());
const media = ref<Omit<Media, "progress">[]>([]);
const titles = computed(() => media.value.filter((entry) => !isBook(entry) && entry.language === language.value).map((entry) => entry.title));
/** Sprache des letzten Imports. Öffnen lässt sich nur, was in der eigenen Lernsprache ist. */
const importedLanguage = ref<LearningLanguage | null>(null);
const canOpen = computed(() => hasLearningLanguage.value && importedLanguage.value === learningLanguage.value);
const imported = ref<ImportResult | null>(null);
const importedBook = ref<BookImportResult | null>(null);
/** null = noch nicht bekannt */
const bookorbit = ref<boolean | null>(null);

async function loadTitles() {
  // Nur Vorschläge für das Titelfeld, der Import geht auch ohne
  media.value = await api.adminMedia().catch(() => []);
}

/** Mit dem ersten Titel einer Sprache kann man sie auch wählen */
const updateLanguages = () => refreshLanguages().catch(() => {});

function onImported(result: ImportResult) {
  imported.value = result;
  importedLanguage.value = language.value;
  importedBook.value = null;
  // Die Meldung steht oben, das Upload-Formular weiter unten
  window.scrollTo({ top: 0, behavior: "smooth" });
  loadTitles();
  updateLanguages();
}

function onBookImported(result: BookImportResult) {
  importedBook.value = result;
  importedLanguage.value = language.value;
  imported.value = null;
  window.scrollTo({ top: 0, behavior: "smooth" });
  updateLanguages();
}

onMounted(loadTitles);
onMounted(async () => {
  bookorbit.value = (await api.features().catch(() => null))?.bookorbit ?? null;
});
</script>

<template>
  <div class="import-section">
    <div class="language-bar">
      <LanguageTabs v-model="language" label="Language of the import" />
      <span class="muted">Only people learning {{ languageNames[language] }} see what you import here.</span>
    </div>
    <p v-if="imported" class="success" role="status">
      Imported {{ imported.subtitleCount }} subtitle {{ imported.subtitleCount === 1 ? "line" : "lines" }}.
      <RouterLink v-if="canOpen" :to="{ name: 'episode', params: { id: imported.mediaUnitId } }">Open vocabulary</RouterLink>
      <RouterLink v-else-if="!languagesChosen" :to="{ name: 'languages' }">Choose the language you want to learn</RouterLink>
      <template v-else>You see it when you learn {{ languageNames[importedLanguage!] }}.</template>
    </p>
    <p v-if="importedBook" class="success" role="status">
      Imported {{ importedBook.title }} ({{ countLabel(importedBook.chapterCount, "chapter") }}, {{ countLabel(importedBook.sentenceCount, "sentence") }}).
      <RouterLink v-if="canOpen" :to="{ name: 'series', params: { id: importedBook.mediaId } }">Open book</RouterLink>
      <RouterLink v-else-if="!languagesChosen" :to="{ name: 'languages' }">Choose the language you want to learn</RouterLink>
      <template v-else>You see it when you learn {{ languageNames[importedLanguage!] }}.</template>
    </p>
    <template v-if="authConfig.jellyfin?.connected">
      <JellyfinImport :language="language" @imported="onImported" @changed="loadTitles" />
      <AutoImport @changed="loadTitles" />
    </template>
    <p v-else-if="authConfig.jellyfin" class="card muted jf-hint">
      Add a Jellyfin API key under <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Connections</RouterLink> to import
      episodes directly from your library.
    </p>
    <p v-else class="card muted jf-hint">
      Set up <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Jellyfin</RouterLink> to import episodes
      directly from your library.
    </p>
    <ImportForm :key="language" :language="language" :known-titles="titles" @imported="onImported" />
    <BookOrbitImport v-if="bookorbit" :language="language" @imported="onBookImported" />
    <p v-else-if="bookorbit === false" class="card muted jf-hint">
      Set up <RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">BookOrbit</RouterLink> to import books directly
      from your library.
    </p>
    <BookForm :language="language" @imported="onBookImported" />
  </div>
</template>
