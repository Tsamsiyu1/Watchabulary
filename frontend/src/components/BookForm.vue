<script setup lang="ts">
import { ref } from "vue";

import { api, ApiError, type AdminLibrary, type BookImportResult } from "../api/client";

import { languageName, type LearningLanguage } from "../languages";
import { useTargetLibrary } from "../libraries";
import LibrarySelect from "./LibrarySelect.vue";
import { t } from "../i18n";

/** Buch als Datei importieren. Titel, Autor, Kapitel und Titelbild liest der Server aus der Datei. */
const props = defineProps<{ language: LearningLanguage; libraries: AdminLibrary[] }>();
const emit = defineEmits<{ imported: [BookImportResult] }>();

const file = ref<File | null>(null);
const title = ref("");
const library = useTargetLibrary(() => props.libraries, () => "book");
const busy = ref(false);
const error = ref<string | null>(null);
/** Das Buch gibt es schon, es lässt sich ersetzen */
const conflict = ref(false);

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  file.value = input.files?.[0] ?? null;
  // Leeren, damit dieselbe Datei noch einmal gewählt werden kann
  input.value = "";
  error.value = null;
  conflict.value = false;
}

async function submit(replace = false) {
  if (!file.value || busy.value) return;
  busy.value = true;
  error.value = null;
  conflict.value = false;
  const form = new FormData();
  form.append("language", props.language);
  if (title.value.trim()) form.append("title", title.value.trim());
  if (library.value) form.append("libraryId", String(library.value));
  if (replace) form.append("replace", "true");
  form.append("file", file.value);
  try {
    emit("imported", await api.importBook(form));
    file.value = null;
    title.value = "";
  } catch (e) {
    conflict.value = e instanceof ApiError && e.status === 409;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="card import-form" @submit.prevent="submit()">
    <h2>{{ t("Import a book") }}</h2>
    <p class="muted">{{ t("{language} books as EPUB or MOBI (also AZW and AZW3), without copy protection. If you can choose, take EPUB.", { language: languageName(language) }) }}</p>

    <label class="file-drop">
      <input type="file" accept=".epub,.kepub,.mobi,.azw,.azw3,application/epub+zip,application/x-mobipocket-ebook" @change="onFile" />
      <span>{{ file ? file.name : t("Choose file …") }}</span>
    </label>

    <div class="form-grid">
      <label class="span-2">
        {{ t("Title") }}
        <input v-model="title" :placeholder="t('Leave empty to use the title from the file')" />
      </label>
      <LibrarySelect v-model="library" class="span-2" :libraries="libraries" :label="t('Library')" />
    </div>

    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button v-if="conflict" type="button" class="link" @click="submit(true)">{{ t("Replace it") }}</button>
    </p>

    <button type="submit" class="primary" :disabled="!file || busy">
      {{ busy ? t("Analyzing …") : t("Import") }}
    </button>
  </form>
</template>
