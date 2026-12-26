<script setup lang="ts">
import { computed, ref } from "vue";

import { api, ApiError, type AdminLibrary, type ImportResult, type Media } from "../api/client";

import { languageName, type LearningLanguage } from "../languages";
import { libraryName, useTargetLibrary } from "../libraries";
import { kindOf } from "../library";
import LibrarySelect from "./LibrarySelect.vue";
import { t } from "../i18n";

const props = defineProps<{ language: LearningLanguage; libraries: AdminLibrary[]; /** Vorhandene Serien und Filme in dieser Sprache */ known: Omit<Media, "progress">[] }>();
const emit = defineEmits<{ imported: [ImportResult] }>();

const file = ref<File | null>(null);
const title = ref("");
const season = ref<number | null>(1);
const episode = ref<number | null>(1);
const isMovie = ref(false);
/** Die Folge kommt zu einem vorhandenen Titel und damit in dessen Bibliothek */
const existing = computed(() => props.known.find((entry) => entry.title === title.value.trim() && (kindOf(entry) === "movies") === isMovie.value));
const type = computed(() => existing.value?.type ?? (isMovie.value ? "movie" : props.language === "ja" ? "anime" : "series"));
const library = useTargetLibrary(() => props.libraries, () => type.value);
const busy = ref(false);
const error = ref<string | null>(null);
const conflictUnitId = ref<number | null>(null);

const canSubmit = computed(() => !!file.value && title.value.trim() !== "" && !busy.value);

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  file.value = input.files?.[0] ?? null;
  // Titel aus dem Dateinamen vorschlagen, wenn noch leer
  if (file.value && !title.value) {
    title.value = file.value.name.replace(/\.(srt|ass|ssa|vtt)$/i, "").replace(/[._]+/g, " ").trim();
  }
}

async function submit(replace = false) {
  if (!file.value) return;
  busy.value = true;
  error.value = null;
  conflictUnitId.value = null;

  const form = new FormData();
  form.append("language", props.language);
  form.append("title", title.value.trim());
  form.append("type", type.value);
  if (library.value) form.append("libraryId", String(library.value));
  if (!isMovie.value) {
    if (season.value !== null) form.append("season", String(season.value));
    if (episode.value !== null) form.append("episode", String(episode.value));
  }
  if (replace) form.append("replace", "true");
  form.append("file", file.value);

  try {
    emit("imported", await api.importSubtitles(form));
    file.value = null;
    if (episode.value !== null) episode.value++;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      conflictUnitId.value = Number(e.body.mediaUnitId);
    }
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="card import-form" @submit.prevent="submit()">
    <h2>{{ t("Import subtitles") }}</h2>
    <p class="muted">{{ t("SRT, ASS or VTT with {language} text. The format is detected automatically.", { language: languageName(language) }) }}</p>

    <label class="file-drop">
      <input type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" @change="onFile" />
      <span>{{ file ? file.name : t("Choose file …") }}</span>
    </label>

    <div class="form-grid">
      <label class="span-2">
        {{ t("Title") }}
        <input v-model="title" list="known-titles" :placeholder="language === 'ja' ? t('e.g. Detective Conan') : t('e.g. Sherlock')" required />
        <datalist id="known-titles">
          <option v-for="entry in known" :key="entry.id" :value="entry.title" />
        </datalist>
      </label>

      <label class="checkbox span-2">
        <input v-model="isMovie" type="checkbox" />
        {{ t("Movie (no season/episode)") }}
      </label>

      <template v-if="!isMovie">
        <label>
          {{ t("Season") }}
          <input v-model.number="season" type="number" min="0" />
        </label>
        <label>
          {{ t("Episode") }}
          <input v-model.number="episode" type="number" min="0" />
        </label>
      </template>
      <p v-if="existing" class="muted hint span-2">{{ t("Goes to the existing title in “{library}”.", { library: libraryName(existing.library) }) }}</p>
      <LibrarySelect v-else v-model="library" class="span-2" :libraries="libraries" :label="t('Library')" />
    </div>

    <p v-if="error" class="error">
      {{ error }}
      <button v-if="conflictUnitId" type="button" class="link" @click="submit(true)">{{ t("Import again") }}</button>
    </p>

    <button type="submit" class="primary" :disabled="!canSubmit">
      {{ busy ? t("Analyzing …") : t("Import") }}
    </button>
  </form>
</template>
