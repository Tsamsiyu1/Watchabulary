<script setup lang="ts">
import { computed, ref } from "vue";

import { api, ApiError, type ImportResult } from "../api/client";

const props = defineProps<{ knownTitles: string[] }>();
const emit = defineEmits<{ imported: [ImportResult] }>();

const file = ref<File | null>(null);
const title = ref("");
const type = ref("anime");
const season = ref<number | null>(1);
const episode = ref<number | null>(1);
const isMovie = ref(false);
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
  form.append("title", title.value.trim());
  form.append("type", isMovie.value ? "movie" : type.value);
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
    <h2>Untertitel importieren</h2>
    <p class="muted">SRT, ASS oder VTT. Das Format wird automatisch erkannt.</p>

    <label class="file-drop">
      <input type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" @change="onFile" />
      <span>{{ file ? file.name : "Datei auswählen …" }}</span>
    </label>

    <div class="form-grid">
      <label class="span-2">
        Titel
        <input v-model="title" list="known-titles" placeholder="z. B. Detektiv Conan" required />
        <datalist id="known-titles">
          <option v-for="known in props.knownTitles" :key="known" :value="known" />
        </datalist>
      </label>

      <label class="checkbox span-2">
        <input v-model="isMovie" type="checkbox" />
        Film (keine Staffel/Folge)
      </label>

      <template v-if="!isMovie">
        <label>
          Staffel
          <input v-model.number="season" type="number" min="0" />
        </label>
        <label>
          Folge
          <input v-model.number="episode" type="number" min="0" />
        </label>
        <label class="span-2">
          Art
          <select v-model="type">
            <option value="anime">Anime</option>
            <option value="series">Serie</option>
            <option value="drama">Drama</option>
          </select>
        </label>
      </template>
    </div>

    <p v-if="error" class="error">
      {{ error }}
      <button v-if="conflictUnitId" type="button" class="link" @click="submit(true)">Neu importieren</button>
    </p>

    <button type="submit" class="primary" :disabled="!canSubmit">
      {{ busy ? "Wird analysiert …" : "Importieren" }}
    </button>
  </form>
</template>
