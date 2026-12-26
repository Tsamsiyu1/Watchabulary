<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

import { api, bookOrbitCoverUrl, type AdminLibrary, type BookImportResult, type BookOrbitBook } from "../api/client";

import type { LearningLanguage } from "../languages";
import { useTargetLibrary } from "../libraries";
import LibrarySelect from "./LibrarySelect.vue";
import { t } from "../i18n";

/** Bücher aus BookOrbit suchen und importieren */
const props = defineProps<{ language: LearningLanguage; libraries: AdminLibrary[] }>();
const emit = defineEmits<{ imported: [BookImportResult] }>();

const library = useTargetLibrary(() => props.libraries, () => "book");
const search = ref("");
const books = ref<BookOrbitBook[]>([]);
const total = ref(0);
const loading = ref(false);
const error = ref<string | null>(null);
/** Buch, das gerade importiert wird. Eins nach dem anderen, die Analyse lastet den Server aus. */
const importing = ref<number | null>(null);
/** Buch-ID → Fehler beim Importieren */
const failed = ref<Record<number, string>>({});
let page = 0;
/** Zählt die Anfragen, damit eine langsame alte Antwort die neue nicht überschreibt */
let latest = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

async function load(nextPage: number) {
  const request = ++latest;
  loading.value = true;
  error.value = null;
  try {
    const result = await api.bookOrbitBooks(props.language, search.value, nextPage);
    if (request !== latest) return;
    books.value = nextPage === 0 ? result.books : [...books.value, ...result.books];
    total.value = result.total;
    page = nextPage;
  } catch (e) {
    if (request === latest) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (request === latest) loading.value = false;
  }
}

function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(0), 300);
}

async function importBook(book: BookOrbitBook) {
  const replace = book.mediaId !== null;
  if (replace && !window.confirm(t("Import {title} again? This replaces its chapters. Learned words are kept.", { title: book.title }))) return;
  importing.value = book.id;
  const { [book.id]: _, ...others } = failed.value;
  failed.value = others;
  try {
    const result = await api.bookOrbitImport(props.language, book.id, { replace, libraryId: library.value });
    book.mediaId = result.mediaId;
    emit("imported", result);
  } catch (e) {
    failed.value = { ...failed.value, [book.id]: e instanceof Error ? e.message : String(e) };
  } finally {
    importing.value = null;
  }
}

const details = (book: BookOrbitBook) =>
  [
    book.authors.join(", "),
    book.series && [book.series, book.seriesIndex].filter(Boolean).join(" "),
    book.files[0]?.format.toUpperCase(),
  ]
    .filter(Boolean)
    .join(" · ");

onMounted(() => load(0));
watch(
  () => props.language,
  () => {
    failed.value = {};
    load(0);
  },
);
onBeforeUnmount(() => clearTimeout(searchTimer));
</script>

<template>
  <section class="card jellyfin-import">
    <h2>{{ t("Import from BookOrbit") }}</h2>
    <div class="import-target">
      <LibrarySelect v-model="library" :libraries="libraries" :label="t('Library for new books')" />
    </div>
    <input v-model="search" type="search" :placeholder="t('Search title or author')" :aria-label="t('Search BookOrbit')" @input="onSearchInput" />
    <ul v-if="books.length" class="jf-results">
      <li v-for="book in books" :key="book.id" class="book-result">
        <img v-if="book.hasCover" :src="bookOrbitCoverUrl(book.id)" alt="" loading="lazy" />
        <span v-else class="jf-placeholder" />
        <div>
          <strong :lang="language">{{ book.title }}</strong>
          <span class="muted">{{ details(book) }}</span>
          <RouterLink v-if="book.mediaId" :to="{ name: 'series', params: { id: book.mediaId } }" class="text-link">{{ t("Imported, open book") }}</RouterLink>
          <span v-if="failed[book.id]" class="book-error" role="alert">{{ failed[book.id] }}</span>
        </div>
        <button type="button" :disabled="importing !== null || !book.files.length" :aria-label="t('Import {title}', { title: book.title })" @click="importBook(book)">
          {{ importing === book.id ? t("Importing …") : book.mediaId ? t("Import again") : t("Import") }}
        </button>
      </li>
    </ul>
    <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
    <button v-else-if="books.length < total" type="button" @click="load(page + 1)">{{ t("Show more") }}</button>
    <p v-if="!loading && !error && books.length === 0" class="muted">{{ t("No EPUB or MOBI books found.") }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>
