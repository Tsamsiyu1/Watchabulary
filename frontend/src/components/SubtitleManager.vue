<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, countLabel, isBook, unitLabel, type ImportResult, type Media, type MediaUnit } from "../api/client";
import { authConfig } from "../auth";
import { languageName } from "../languages";
import { learningLanguage } from "../settings";
import SubtitleSearch from "./SubtitleSearch.vue";
import { t } from "../i18n";

/** Importiertes in den Server-Einstellungen: Untertitel ändern oder löschen, Bücher löschen. */
type Entry = Omit<Media, "progress">;
const media = ref<Entry[]>([]);
/** Die Sprache steht nur dabei, wenn es mehrere gibt */
const mixed = computed(() => new Set(media.value.map((entry) => entry.language)).size > 1);
/** Die Seiten der Titel zeigen nur, was in der eigenen Lernsprache ist */
const canOpen = (entry: Entry) => entry.language === learningLanguage.value;
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
/** Folge, für die gerade andere Untertitel ausgesucht werden */
const changing = ref<number | null>(null);

const canSearch = computed(() => Boolean(authConfig.value.jellyfin?.connected));
const lines = (count: number) => countLabel(count, "subtitle line");
const nameOf = (entry: Entry, unit: MediaUnit) => (unit.number === null ? entry.title : `${entry.title}, ${unitLabel(unit)}`);

const load = async () => {
  media.value = await api.adminMedia();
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

const onReplaced = (entry: Entry, unit: MediaUnit, result: ImportResult) =>
  run(async () => {
    changing.value = null;
    return t("Subtitles changed for {name} ({lines}).", { name: nameOf(entry, unit), lines: lines(result.subtitleCount) });
  });

function onFile(entry: Entry, unit: MediaUnit, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Leeren, damit dieselbe Datei nach einem Fehler noch einmal gewählt werden kann
  input.value = "";
  if (!file) return;
  run(async () => {
    const result = await api.replaceSubtitles(unit.id, file);
    changing.value = null;
    return t("Subtitles changed for {name} ({lines}).", { name: nameOf(entry, unit), lines: lines(result.subtitleCount) });
  });
}

function remove(entry: Entry, unit: MediaUnit) {
  const name = nameOf(entry, unit);
  if (!window.confirm(t("Delete the subtitles of {name}? It disappears from the library for everyone. Learned words are kept.", { name }))) return;
  run(async () => {
    await api.deleteMediaUnit(unit.id);
    return t("Deleted {name}.", { name });
  });
}

function removeBook(entry: Entry) {
  if (!window.confirm(t("Delete the book {title}? It disappears from the library for everyone. Learned words are kept.", { title: entry.title }))) return;
  run(async () => {
    await api.deleteMedia(entry.id);
    return t("Deleted {title}.", { title: entry.title });
  });
}

const works = computed(() => media.value.filter((entry) => !isBook(entry)));
const books = computed(() => media.value.filter(isBook));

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
      <h2>{{ t("Imported subtitles") }}</h2>
      <p class="muted">{{ t("Change the subtitles of an episode or movie, or delete them. Learned words are kept either way.") }}</p>
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
      <p v-else-if="works.length === 0" class="muted">{{ t("Nothing imported yet.") }}</p>

      <details v-for="entry in works" :key="entry.id" :open="works.length === 1">
        <summary>
          <strong>{{ entry.title }}</strong>
          <span v-if="mixed" class="badge">{{ languageName(entry.language) }}</span>
          <span v-if="entry.units.some((u) => u.number !== null)" class="muted">
            {{ countLabel(entry.units.length, "episode") }}
          </span>
          <span v-else class="muted">{{ t("Movie") }}</span>
        </summary>
        <ul class="user-list">
          <li v-for="unit in entry.units" :key="unit.id">
            <div class="user-row">
              <div>
                <RouterLink v-if="canOpen(entry)" :to="{ name: 'episode', params: { id: unit.id } }">{{ unitLabel(unit) }}</RouterLink>
                <span v-else>{{ unitLabel(unit) }}</span>
                <p class="muted">{{ lines(unit.subtitleCount) }}</p>
              </div>
              <div class="user-actions">
                <button type="button" :disabled="busy" :aria-expanded="changing === unit.id" @click="toggle(unit)">
                  {{ changing === unit.id ? t("Cancel") : t("Change") }}
                </button>
                <button type="button" class="danger" :disabled="busy" @click="remove(entry, unit)">{{ t("Delete") }}</button>
              </div>
            </div>
            <div v-if="changing === unit.id" class="subtitle-change">
              <SubtitleSearch
                v-if="canSearch && unit.jellyfinItemId"
                :item-id="unit.jellyfinItemId"
                :language="entry.language"
                :media-unit-id="unit.id"
                @imported="onReplaced(entry, unit, $event)"
                @close="changing = null"
              />
              <p v-else class="muted">
                {{ unit.jellyfinItemId ? t("Add a Jellyfin API key under Connections to search for subtitles.") : t("The search needs an episode imported from Jellyfin.") }}
              </p>
              <label class="file-drop">
                <input type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" :disabled="busy" @change="onFile(entry, unit, $event)" />
                <span>{{ busy ? t("Analyzing …") : t("Use a subtitle file …") }}</span>
              </label>
            </div>
          </li>
        </ul>
      </details>
    </section>

    <section v-if="books.length" class="card">
      <h2>{{ t("Imported books") }}</h2>
      <p class="muted">{{ t("To replace a book, import it again. Learned words are kept.") }}</p>
      <ul class="user-list">
        <li v-for="entry in books" :key="entry.id" class="user-row">
          <div>
            <RouterLink v-if="canOpen(entry)" :to="{ name: 'series', params: { id: entry.id } }">{{ entry.title }}</RouterLink>
            <span v-else>{{ entry.title }}</span>
            <p class="muted">{{ [mixed && languageName(entry.language), entry.author, countLabel(entry.units.length, "chapter")].filter(Boolean).join(" · ") }}</p>
          </div>
          <div class="user-actions">
            <button type="button" class="danger" :disabled="busy" @click="removeBook(entry)">{{ t("Delete") }}</button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
