<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, countLabel, isBook, type AdminLibrary, type BookImportResult, type ImportResult, type Media } from "../api/client";
import { authConfig } from "../auth";
import { languageName, type LearningLanguage } from "../languages";
import { adminLanguage, hasLearningLanguage, languagesChosen, learningLanguage, refreshLanguages } from "../settings";
import AiWords from "./AiWords.vue";
import AutoImport from "./AutoImport.vue";
import BookForm from "./BookForm.vue";
import BookOrbitImport from "./BookOrbitImport.vue";
import ImportForm from "./ImportForm.vue";
import JellyfinImport from "./JellyfinImport.vue";
import LanguageTabs from "./LanguageTabs.vue";
import TextWith from "./TextWith.vue";
import { t } from "../i18n";

/** Import in den Server-Einstellungen: aus Jellyfin, aus BookOrbit oder als Datei. */
const language = ref<LearningLanguage>(adminLanguage());
const media = ref<Omit<Media, "progress">[]>([]);
const libraries = ref<AdminLibrary[]>([]);
const known = computed(() => media.value.filter((entry) => !isBook(entry) && entry.language === language.value));
/** Sprache des letzten Imports. Öffnen lässt sich nur, was in der eigenen Lernsprache ist. */
const importedLanguage = ref<LearningLanguage | null>(null);
const canOpen = computed(() => hasLearningLanguage.value && importedLanguage.value === learningLanguage.value);
const imported = ref<ImportResult | null>(null);
const importedBook = ref<BookImportResult | null>(null);
/** null = noch nicht bekannt */
const bookorbit = ref<boolean | null>(null);

async function loadTitles() {
  // Nur Vorschläge, der Import geht auch ohne
  [media.value, libraries.value] = await Promise.all([api.adminMedia().catch(() => []), api.listLibraries().catch(() => [])]);
}

const aiWords = ref<InstanceType<typeof AiWords> | null>(null);
/** Nach jedem Import können neue Wörter auf die KI warten */
const onChanged = () => {
  loadTitles();
  aiWords.value?.load();
};

/** Mit dem ersten Titel einer Sprache kann man sie auch wählen */
const updateLanguages = () => refreshLanguages().catch(() => {});

function onImported(result: ImportResult) {
  imported.value = result;
  importedLanguage.value = language.value;
  importedBook.value = null;
  // Die Meldung steht oben, das Upload-Formular weiter unten
  window.scrollTo({ top: 0, behavior: "smooth" });
  onChanged();
  updateLanguages();
}

function onBookImported(result: BookImportResult) {
  importedBook.value = result;
  importedLanguage.value = language.value;
  imported.value = null;
  window.scrollTo({ top: 0, behavior: "smooth" });
  onChanged();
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
      <LanguageTabs v-model="language" :label="t('Language of the import')" />
      <span class="muted">{{ t("Only people learning {language} see what you import here.", { language: languageName(language) }) }}</span>
    </div>
    <p v-if="imported" class="success" role="status">
      {{ t("Imported {n} subtitle line.|Imported {n} subtitle lines.", { n: imported.subtitleCount }) }}
      <RouterLink v-if="canOpen" :to="{ name: 'episode', params: { id: imported.mediaUnitId } }">{{ t("Open vocabulary") }}</RouterLink>
      <RouterLink v-else-if="!languagesChosen" :to="{ name: 'languages' }">{{ t("Choose the language you want to learn") }}</RouterLink>
      <template v-else>{{ t("You see it when you learn {language}.", { language: languageName(importedLanguage!) }) }}</template>
    </p>
    <p v-if="importedBook" class="success" role="status">
      {{ t("Imported {title} ({chapters}, {sentences}).", { title: importedBook.title, chapters: countLabel(importedBook.chapterCount, "chapter"), sentences: countLabel(importedBook.sentenceCount, "sentence") }) }}
      <RouterLink v-if="canOpen" :to="{ name: 'series', params: { id: importedBook.mediaId } }">{{ t("Open book") }}</RouterLink>
      <RouterLink v-else-if="!languagesChosen" :to="{ name: 'languages' }">{{ t("Choose the language you want to learn") }}</RouterLink>
      <template v-else>{{ t("You see it when you learn {language}.", { language: languageName(importedLanguage!) }) }}</template>
    </p>
    <AiWords ref="aiWords" :language="language" :media="media" />
    <template v-if="authConfig.jellyfin?.connected">
      <JellyfinImport :language="language" :libraries="libraries" :known="known" @imported="onImported" @changed="onChanged" />
      <AutoImport @changed="onChanged" />
    </template>
    <p v-else-if="authConfig.jellyfin" class="card muted jf-hint">
      <TextWith text="Add a Jellyfin API key under {link} to import episodes directly from your library."><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">{{ t("Connections") }}</RouterLink></template></TextWith>
    </p>
    <p v-else class="card muted jf-hint">
      <TextWith text="Set up {link} to import episodes directly from your library."><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">Jellyfin</RouterLink></template></TextWith>
    </p>
    <ImportForm :key="language" :language="language" :libraries="libraries" :known="known" @imported="onImported" />
    <BookOrbitImport v-if="bookorbit" :language="language" :libraries="libraries" @imported="onBookImported" />
    <p v-else-if="bookorbit === false" class="card muted jf-hint">
      <TextWith text="Set up {link} to import books directly from your library."><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">BookOrbit</RouterLink></template></TextWith>
    </p>
    <BookForm :language="language" :libraries="libraries" @imported="onBookImported" />
  </div>
</template>
