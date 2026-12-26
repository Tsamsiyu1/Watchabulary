<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, countLabel, type AdminLibrary, type Media } from "../api/client";
import { languageName } from "../languages";
import { libraryName } from "../libraries";
import { kindOf } from "../library";
import LibrarySelect from "./LibrarySelect.vue";
import MediaPoster from "./MediaPoster.vue";
import ModalDialog from "./ModalDialog.vue";
import TextWith from "./TextWith.vue";
import TitleEditor from "./TitleEditor.vue";
import { t } from "../i18n";

/** Bibliotheken in den Server-Einstellungen: anlegen, umbenennen, löschen und Titel zwischen ihnen verschieben. */
type Entry = Omit<Media, "progress">;
const libraries = ref<AdminLibrary[]>([]);
const media = ref<Entry[]>([]);
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const search = ref("");

/** Die Sprache steht nur dabei, wenn es mehrere gibt */
const mixed = computed(() => new Set(media.value.map((entry) => entry.language)).size > 1);
const found = computed(() => {
  const wanted = search.value.trim().toLowerCase();
  return media.value.filter((entry) => `${entry.title} ${entry.author ?? ""}`.toLowerCase().includes(wanted));
});
const sections = computed(() =>
  libraries.value
    .map((library) => ({ library, entries: found.value.filter((entry) => entry.library?.id === library.id) }))
    .filter(({ entries }) => entries.length || !search.value.trim()),
);

function subtitleOf(entry: Entry) {
  const kind = kindOf(entry);
  const size = kind === "movies" ? t("Movie") : countLabel(entry.units.length, kind === "books" ? "chapter" : "episode");
  return [mixed.value && languageName(entry.language), entry.author, size].filter(Boolean).join(" · ");
}

const openedId = ref<number | null>(null);
/** Verschwindet mit der letzten Folge, dann schließt sich das Fenster */
const opened = computed(() => media.value.find((entry) => entry.id === openedId.value) ?? null);

const selecting = ref(false);
const selected = ref(new Set<number>());
const target = ref<number>();

/** Bibliothek, die gerade umbenannt wird, "new" beim Anlegen */
const naming = ref<AdminLibrary | "new" | null>(null);
const newName = ref("");
const deleting = ref<AdminLibrary | null>(null);
const moveTo = ref<number>();
const others = computed(() => libraries.value.filter((library) => library.id !== deleting.value?.id));
const inDialog = computed(() => Boolean(opened.value || naming.value || deleting.value));

const load = async () => {
  [libraries.value, media.value] = await Promise.all([api.listLibraries(), api.adminMedia()]);
};

function clear() {
  message.value = null;
  error.value = null;
}

/** Führt eine Aktion aus und lädt danach alles neu. Die Meldung steht im offenen Fenster, sonst über der Liste. */
async function run(action: () => Promise<string>) {
  clear();
  busy.value = true;
  try {
    const done = await action();
    await load();
    message.value = done;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function toggle(id: number) {
  if (!selected.value.delete(id)) selected.value.add(id);
}

function onPoster(entry: Entry) {
  if (selecting.value) return toggle(entry.id);
  clear();
  openedId.value = entry.id;
}

function selectAll(entries: Entry[]) {
  const all = entries.every(({ id }) => selected.value.has(id));
  for (const { id } of entries) {
    if (all) selected.value.delete(id);
    else selected.value.add(id);
  }
}

function setSelecting(on: boolean) {
  clear();
  selecting.value = on;
  selected.value.clear();
  target.value = undefined;
}

const moveSelected = () =>
  run(async () => {
    const library = libraries.value.find(({ id }) => id === target.value)!;
    const { moved } = await api.moveToLibrary(library.id, [...selected.value]);
    selected.value.clear();
    selecting.value = false;
    return t("Moved {n} title to “{library}”.|Moved {n} titles to “{library}”.", { n: moved, library: libraryName(library) });
  });

function openNaming(library: AdminLibrary | "new") {
  clear();
  newName.value = library === "new" ? "" : libraryName(library);
  naming.value = library;
}

const saveName = () =>
  run(async () => {
    const name = newName.value.trim();
    const library = naming.value;
    if (library === "new") await api.createLibrary(name);
    else if (library) await api.renameLibrary(library.id, name);
    naming.value = null;
    return library === "new" ? t("Library “{name}” created.", { name }) : t("Library renamed to “{name}”.", { name });
  });

function openDeleting(library: AdminLibrary) {
  clear();
  moveTo.value = undefined;
  deleting.value = library;
}

const remove = (library: AdminLibrary) =>
  run(async () => {
    await api.deleteLibrary(library.id, moveTo.value);
    deleting.value = null;
    return t("Library “{name}” deleted.", { name: libraryName(library) });
  });

onMounted(async () => {
  await load().catch((e) => (error.value = e instanceof Error ? e.message : String(e)));
  loading.value = false;
});
</script>

<template>
  <div class="import-section library-manager">
    <template v-if="!inDialog">
      <p v-if="message" class="success" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </template>

    <section class="card">
      <div class="user-bar">
        <h2>{{ t("Libraries") }}</h2>
        <div class="user-actions">
          <button v-if="media.length" type="button" :aria-pressed="selecting" @click="setSelecting(!selecting)">{{ selecting ? t("Cancel") : t("Move titles") }}</button>
          <button type="button" class="primary" @click="openNaming('new')">{{ t("New library") }}</button>
        </div>
      </div>
      <p class="muted">
        <TextWith text="Click a title to move it, change its subtitles or delete it. Who sees which library is set under {link}."><template #link><RouterLink :to="{ name: 'users' }">{{ t("Users") }}</RouterLink></template></TextWith>
      </p>
      <input v-if="media.length > 8" v-model="search" type="search" :placeholder="t('Search title or author')" :aria-label="t('Search title or author')" />
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
    </section>

    <form v-if="selecting" class="card library-move" @submit.prevent="moveSelected">
      <strong role="status">{{ t("{n} title selected|{n} titles selected", { n: selected.size }) }}</strong>
      <LibrarySelect v-model="target" :libraries="libraries" :label="t('Move to')" />
      <button type="submit" class="primary" :disabled="busy || !selected.size || !target">{{ t("Move") }}</button>
    </form>

    <section v-for="{ library, entries } in sections" :key="library.id" class="card">
      <div class="user-bar">
        <h2>{{ libraryName(library) }} <small class="muted">{{ countLabel(library.titles, "title") }}</small></h2>
        <div class="user-actions">
          <button v-if="selecting" type="button" :disabled="!entries.length" @click="selectAll(entries)">{{ t("Select all") }}</button>
          <template v-else>
            <button type="button" :aria-label="t('Rename {name}', { name: libraryName(library) })" @click="openNaming(library)">{{ t("Rename") }}</button>
            <button v-if="libraries.length > 1" type="button" class="danger" :aria-label="t('Delete {name}', { name: libraryName(library) })" @click="openDeleting(library)">{{ t("Delete") }}</button>
          </template>
        </div>
      </div>
      <p v-if="!entries.length" class="muted">{{ t("No titles yet. Choose this library when importing, or move titles here.") }}</p>
      <div v-else class="poster-grid">
        <button
          v-for="entry in entries"
          :key="entry.id"
          type="button"
          class="poster-link"
          :class="{ active: selected.has(entry.id) }"
          :aria-pressed="selecting ? selected.has(entry.id) : undefined"
          @click="onPoster(entry)"
        >
          <MediaPoster :src="entry.artwork.posterUrl" :title="entry.title" :subtitle="subtitleOf(entry)" />
        </button>
      </div>
    </section>
    <p v-if="!loading && !sections.length" class="muted">{{ t("No titles match.") }}</p>

    <ModalDialog v-if="opened" :key="opened.id" :title="opened.title" @close="(openedId = null), clear()">
      <div class="modal-status">
        <p v-if="message" class="success" role="status">{{ message }}</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </div>
      <TitleEditor :entry="opened" :libraries="libraries" :busy="busy" :run="run" />
    </ModalDialog>

    <ModalDialog v-if="naming" :title="naming === 'new' ? t('New library') : t('Rename {name}', { name: libraryName(naming) })" small @close="(naming = null), clear()">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <form class="stack" @submit.prevent="saveName">
        <label>
          {{ t("Name") }}
          <input v-model="newName" maxlength="100" required autofocus />
        </label>
        <p v-if="naming === 'new'" class="muted hint">{{ t("Users who may only see certain libraries do not see a new one until you allow it.") }}</p>
        <button type="submit" class="primary" :disabled="busy || !newName.trim()">{{ t("Save") }}</button>
      </form>
    </ModalDialog>

    <ModalDialog v-if="deleting" :title="t('Delete {name}?', { name: libraryName(deleting) })" small @close="(deleting = null), clear()">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div v-if="deleting.titles" class="stack">
        <p>{{ t("Its titles are kept. Which library should they move to? Only users who may see that one will see them.") }}</p>
        <LibrarySelect v-model="moveTo" :libraries="others" :label="t('Move to')" />
      </div>
      <p v-else>{{ t("This library is empty.") }}</p>
      <div class="user-actions">
        <button type="button" @click="deleting = null">{{ t("Cancel") }}</button>
        <button type="button" class="danger" :disabled="busy || Boolean(deleting.titles && !moveTo)" @click="remove(deleting)">{{ t("Delete") }}</button>
      </div>
    </ModalDialog>
  </div>
</template>
