<script setup lang="ts">
import { computed, ref } from "vue";

import { api, countLabel, isBook, unitLabel, type AdminLibrary, type ImportResult, type Media, type MediaUnit } from "../api/client";
import { authConfig } from "../auth";
import { libraryName } from "../libraries";
import { learningLanguage } from "../settings";
import LibrarySelect from "./LibrarySelect.vue";
import SubtitleSearch from "./SubtitleSearch.vue";
import { t } from "../i18n";

/** Ein importierter Titel in den Server-Einstellungen: verschieben, Untertitel ändern oder löschen, Bücher löschen. */
const props = defineProps<{
  entry: Omit<Media, "progress">;
  libraries: AdminLibrary[];
  busy: boolean;
  /** Führt die Aktion aus, lädt alles neu und zeigt die Meldung, die sie liefert */
  run: (action: () => Promise<string>) => Promise<void>;
}>();

/** Folge, für die gerade andere Untertitel ausgesucht werden */
const changing = ref<number | null>(null);
const book = computed(() => isBook(props.entry));
/** Die Seiten der Titel zeigen nur, was in der eigenen Lernsprache ist */
const canOpen = computed(() => props.entry.language === learningLanguage.value);
const canSearch = computed(() => Boolean(authConfig.value.jellyfin?.connected));
const lines = (count: number) => countLabel(count, "subtitle line");
const nameOf = (unit: MediaUnit) => (unit.number === null ? props.entry.title : `${props.entry.title}, ${unitLabel(unit)}`);

const library = computed({
  get: () => props.entry.library?.id,
  set: (id) => {
    const target = props.libraries.find((entry) => entry.id === id);
    if (!target) return;
    const { id: mediaId, title } = props.entry;
    props.run(async () => {
      await api.moveToLibrary(target.id, [mediaId]);
      return t("Moved {title} to “{library}”.", { title, library: libraryName(target) });
    });
  },
});

const changed = (unit: MediaUnit, result: ImportResult) => {
  changing.value = null;
  return t("Subtitles changed for {name} ({lines}).", { name: nameOf(unit), lines: lines(result.subtitleCount) });
};
const onReplaced = (unit: MediaUnit, result: ImportResult) => props.run(async () => changed(unit, result));

function onFile(unit: MediaUnit, event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Leeren, damit dieselbe Datei nach einem Fehler noch einmal gewählt werden kann
  input.value = "";
  if (file) props.run(async () => changed(unit, await api.replaceSubtitles(unit.id, file)));
}

function remove(unit: MediaUnit) {
  const name = nameOf(unit);
  if (!window.confirm(t("Delete the subtitles of {name}? It disappears from the library for everyone. Learned words are kept.", { name }))) return;
  props.run(async () => {
    await api.deleteMediaUnit(unit.id);
    return t("Deleted {name}.", { name });
  });
}

function removeBook() {
  const { id, title } = props.entry;
  if (!window.confirm(t("Delete the book {title}? It disappears from the library for everyone. Learned words are kept.", { title }))) return;
  props.run(async () => {
    await api.deleteMedia(id);
    return t("Deleted {title}.", { title });
  });
}
</script>

<template>
  <div class="stack">
    <LibrarySelect v-model="library" :libraries="libraries" :label="t('Library')" :disabled="busy" />
  </div>

  <template v-if="book">
    <p class="muted">{{ t("To replace a book, import it again. Learned words are kept.") }}</p>
    <div class="user-actions">
      <RouterLink v-if="canOpen" class="button" :to="{ name: 'series', params: { id: entry.id } }">{{ t("Open book") }}</RouterLink>
      <button type="button" class="danger" :disabled="busy" @click="removeBook">{{ t("Delete") }}</button>
    </div>
  </template>

  <template v-else>
    <h3>{{ t("Subtitles") }}</h3>
    <p class="muted">{{ t("Change the subtitles of an episode or movie, or delete them. Learned words are kept either way.") }}</p>
    <ul class="user-list">
      <li v-for="unit in entry.units" :key="unit.id">
        <div class="user-row">
          <div>
            <RouterLink v-if="canOpen" class="text-link" :to="{ name: 'episode', params: { id: unit.id } }">{{ unitLabel(unit) }}</RouterLink>
            <span v-else>{{ unitLabel(unit) }}</span>
            <p class="muted">{{ lines(unit.subtitleCount) }}</p>
          </div>
          <div class="user-actions">
            <button type="button" :disabled="busy" :aria-expanded="changing === unit.id" @click="changing = changing === unit.id ? null : unit.id">
              {{ changing === unit.id ? t("Cancel") : t("Change") }}
            </button>
            <button type="button" class="danger" :disabled="busy" @click="remove(unit)">{{ t("Delete") }}</button>
          </div>
        </div>
        <div v-if="changing === unit.id" class="subtitle-change">
          <SubtitleSearch
            v-if="canSearch && unit.jellyfinItemId"
            :item-id="unit.jellyfinItemId"
            :language="entry.language"
            :media-unit-id="unit.id"
            @imported="onReplaced(unit, $event)"
            @close="changing = null"
          />
          <p v-else class="muted">
            {{ unit.jellyfinItemId ? t("Add a Jellyfin API key under Connections to search for subtitles.") : t("The search needs an episode imported from Jellyfin.") }}
          </p>
          <label class="file-drop">
            <input type="file" accept=".srt,.ass,.ssa,.vtt,text/plain" :disabled="busy" @change="onFile(unit, $event)" />
            <span>{{ busy ? t("Analyzing …") : t("Use a subtitle file …") }}</span>
          </label>
        </div>
      </li>
    </ul>
  </template>
</template>
