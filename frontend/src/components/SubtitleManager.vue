<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, unitLabel, type ImportResult, type Media, type MediaUnit } from "../api/client";
import { authConfig, currentUser } from "../auth";
import SubtitleSearch from "./SubtitleSearch.vue";

/** Importierte Untertitel in den Server-Einstellungen: ändern oder löschen. */
const media = ref<Media[]>([]);
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
/** Folge, für die gerade andere Untertitel ausgesucht werden */
const changing = ref<number | null>(null);

const canSearch = computed(() => authConfig.value.jellyfin && Boolean(currentUser.value?.jellyfinLinked));
const lines = (count: number) => `${count.toLocaleString("en-US")} subtitle ${count === 1 ? "line" : "lines"}`;
const nameOf = (entry: Media, unit: MediaUnit) => (unit.number === null ? entry.title : `${entry.title}, ${unitLabel(unit)}`);

const load = async () => {
  media.value = await api.listMedia();
};

async function run(action: () => Promise<string>) {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    message.value = await action();
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function toggle(unit: MediaUnit) {
  changing.value = changing.value === unit.id ? null : unit.id;
}

const onReplaced = (entry: Media, unit: MediaUnit, result: ImportResult) =>
  run(async () => {
    changing.value = null;
    return `Subtitles changed for ${nameOf(entry, unit)} (${lines(result.subtitleCount)}).`;
  });

function onFile(entry: Media, unit: MediaUnit, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Leeren, damit dieselbe Datei nach einem Fehler noch einmal gewählt werden kann
  input.value = "";
  if (!file) return;
  run(async () => {
    const result = await api.replaceSubtitles(unit.id, file);
    changing.value = null;
    return `Subtitles changed for ${nameOf(entry, unit)} (${lines(result.subtitleCount)}).`;
  });
}

function remove(entry: Media, unit: MediaUnit) {
  const name = nameOf(entry, unit);
  if (!window.confirm(`Delete the subtitles of ${name}? It disappears from the library for everyone. Learned words are kept.`)) return;
  run(async () => {
    await api.deleteMediaUnit(unit.id);
    return `Deleted ${name}.`;
  });
}

onMounted(async () => {
  try {
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="import-section">
    <p v-if="message" class="success" role="status">{{ message }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <section class="card subtitle-manager">
      <h2>Imported subtitles</h2>
      <p class="muted">Change the subtitles of an episode or movie, or delete them. Learned words are kept either way.</p>
      <p v-if="loading" class="muted">Loading …</p>
      <p v-else-if="media.length === 0" class="muted">Nothing imported yet.</p>

      <details v-for="entry in media" :key="entry.id" :open="media.length === 1">
        <summary>
          <strong>{{ entry.title }}</strong>
          <span v-if="entry.units.some((u) => u.number !== null)" class="muted">
            {{ entry.units.length }} {{ entry.units.length === 1 ? "episode" : "episodes" }}
          </span>
          <span v-else class="muted">Movie</span>
        </summary>
        <ul class="user-list">
          <li v-for="unit in entry.units" :key="unit.id">
            <div class="user-row">
              <div>
                <RouterLink :to="{ name: 'episode', params: { id: unit.id } }">{{ unitLabel(unit) }}</RouterLink>
                <p class="muted">{{ lines(unit.subtitleCount) }}</p>
              </div>
              <div class="user-actions">
                <button type="button" :disabled="busy" :aria-expanded="changing === unit.id" @click="toggle(unit)">
                  {{ changing === unit.id ? "Cancel" : "Change" }}
                </button>
                <button type="button" class="danger" :disabled="busy" @click="remove(entry, unit)">Delete</button>
              </div>
            </div>
            <div v-if="changing === unit.id" class="subtitle-change">
              <SubtitleSearch
                v-if="canSearch && unit.jellyfinItemId"
                :item-id="unit.jellyfinItemId"
                :media-unit-id="unit.id"
                @imported="onReplaced(entry, unit, $event)"
                @close="changing = null"
              />
              <p v-else class="muted">
                {{ unit.jellyfinItemId ? "Link your Jellyfin under Account to search for subtitles." : "The search needs an episode imported from Jellyfin." }}
              </p>
              <label class="file-drop">
                <input type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" :disabled="busy" @change="onFile(entry, unit, $event)" />
                <span>{{ busy ? "Analyzing …" : "Use a subtitle file …" }}</span>
              </label>
            </div>
          </li>
        </ul>
      </details>
    </section>
  </div>
</template>
