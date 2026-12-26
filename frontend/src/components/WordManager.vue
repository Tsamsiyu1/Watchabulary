<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";

import { api, type AdminWord, type Correction, type ReportReason, type TranslatedExample, type WordFilter, type WordPage } from "../api/client";
import { playScene, sceneOf } from "../scene";
import { canPlay } from "../videos";
import type { LearningLanguage } from "../languages";
import { adminLanguage, refreshDueCounts } from "../settings";
import TranslatedSentence from "./TranslatedSentence.vue";
import LanguageTabs from "./LanguageTabs.vue";
import ProcessWords from "./ProcessWords.vue";
import WordTransfer from "./WordTransfer.vue";
import WordCorrection from "./WordCorrection.vue";
import TextWith from "./TextWith.vue";
import { formatNumber, t, type MessageKey } from "../i18n";

/** Wörter in den Server-Einstellungen: falsch erkannte berichtigen, Lesung und Bedeutung ändern, entfernen, zurückholen. */
const emit = defineEmits<{ open: [count: number] }>();
const route = useRoute();

const filters: { id: WordFilter; label: MessageKey }[] = [
  { id: "attention", label: "Needs attention" },
  { id: "all", label: "All words" },
  { id: "removed", label: "Removed" },
];
const hints: Record<WordFilter, MessageKey> = {
  attention: "These words have no meaning, so nobody can learn them, or someone reported a mistake. Correct the word, add a meaning, or remove what is not a word.",
  all: "Changes apply to everyone.",
  removed: "Removed words are hidden everywhere, also in later imports. Restoring one brings back its learning progress.",
};
const posLabels: Record<string, MessageKey> = {
  NOUN: "noun", VERB: "verb", ADJ: "adjective", ADV: "adverb", PRON: "pronoun", DET: "determiner",
  INTJ: "interjection", CONJ: "conjunction", PREP: "preposition", NUM: "number", PREFIX: "prefix", SUFFIX: "suffix",
};

const reasonLabels: Record<ReportReason, MessageKey> = {
  word: "Wrong word",
  meaning: "Wrong translation",
  reading: "Wrong reading",
  other: "Something else",
};

const language = ref<LearningLanguage>(adminLanguage());
const initialSearch = typeof route.query.search === "string" ? route.query.search : "";
const filter = ref<WordFilter>(initialSearch ? "all" : "attention");
const search = ref(initialSearch);
const page = ref<WordPage | null>(null);
const selected = ref(new Set<number>());
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const editing = ref<number | null>(null);
const form = reactive({ reading: "", meanings: "", lookup: "" });
/** Das Wort selbst wird geändert, nicht nur Lesung und Bedeutung */
const correction = ref<Correction | null>(null);
const correctionReady = ref(true);
/** Zuletzt von selbst eingetragen. Was der Admin geändert hat, bleibt stehen. */
const filled = reactive({ reading: "", meanings: "" });
const lookupError = ref<string | null>(null);
/** Ist DeepL eingerichtet? */
const canTranslate = ref(false);
/** Wort, das DeepL gerade übersetzt */
const translating = ref<number | null>(null);
/** Übersetzte Beispielsätze je Wort */
const sentences = reactive(new Map<number, TranslatedExample[]>());

const words = computed(() => page.value?.words ?? []);
const allSelected = computed(() => words.value.length > 0 && words.value.every((w) => selected.value.has(w.id)));

/** Nur die letzte Anfrage zählt, sonst überholt beim Tippen eine alte Antwort die neue. */
let latest = 0;
async function load(offset = 0) {
  const request = ++latest;
  const next = await api.listWords(language.value, filter.value, search.value, offset);
  if (request !== latest) return;
  page.value = offset ? { ...next, words: [...words.value, ...next.words] } : next;
  if (language.value === adminLanguage()) emit("open", next.counts.attention);
}

async function run(action: () => Promise<string | void>) {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    message.value = (await action()) ?? null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function reset() {
  selected.value = new Set();
  editing.value = null;
  run(() => load());
}

let timer: ReturnType<typeof setTimeout> | undefined;
watch([language, filter], reset);
watch(search, () => {
  clearTimeout(timer);
  timer = setTimeout(reset, 250);
});

function toggle(id: number) {
  const next = new Set(selected.value);
  if (!next.delete(id)) next.add(id);
  selected.value = next;
}
const toggleAll = () => {
  selected.value = new Set(allSelected.value ? [] : words.value.map((w) => w.id));
};

/** Bearbeitete Wörter aus der Liste nehmen, ohne die nachgeladenen Seiten zu verlieren. */
function drop(ids: number[]) {
  if (!page.value) return;
  page.value = { ...page.value, total: page.value.total - ids.length, words: words.value.filter((w) => !ids.includes(w.id)) };
}

async function refreshCounts() {
  const next = await api.listWords(language.value, filter.value, search.value);
  if (page.value) page.value = { ...page.value, counts: next.counts, total: next.total };
  if (words.value.length === 0) page.value = next;
  if (language.value === adminLanguage()) emit("open", next.counts.attention);
  await refreshDueCounts();
}

const setRemoved = (ids: number[], removed: boolean) =>
  run(async () => {
    // Der Server nimmt höchstens 500 auf einmal
    for (let i = 0; i < ids.length; i += 500) await api.setWordsRemoved(ids.slice(i, i + 500), removed);
    selected.value = new Set([...selected.value].filter((id) => !ids.includes(id)));
    if (editing.value !== null && ids.includes(editing.value)) editing.value = null;
    drop(ids);
    await refreshCounts();
    return removed
      ? t("{n} word removed. You can restore it under Removed.|{n} words removed. You can restore them under Removed.", { n: ids.length })
      : t("{n} word restored.|{n} words restored.", { n: ids.length });
  });

function edit(word: AdminWord) {
  lookupError.value = null;
  if (editing.value === word.id) {
    editing.value = null;
    return;
  }
  editing.value = word.id;
  correction.value = null;
  correctionReady.value = true;
  Object.assign(form, { reading: word.reading ?? "", meanings: word.meanings.join("\n"), lookup: word.baseForm });
  Object.assign(filled, { reading: form.reading, meanings: form.meanings });
}

function suggest(entry: { reading: string | null; meanings: string[] }) {
  const next = { reading: entry.reading ?? "", meanings: entry.meanings.join("\n") };
  for (const key of ["reading", "meanings"] as const) {
    if (form[key] === filled[key]) form[key] = next[key];
    filled[key] = next[key];
  }
}

/** Nachgeschlagen wird das richtige Wort */
function correct(next: Correction | null, ready: boolean, word: AdminWord) {
  const before = correction.value?.baseForm ?? word.baseForm;
  if (form.lookup === before) form.lookup = next?.baseForm ?? word.baseForm;
  correction.value = next;
  correctionReady.value = ready;
}

const lines = (text: string) => [...new Set(text.split("\n").map((m) => m.trim()).filter(Boolean))];
const addMeanings = (meanings: string[]) => {
  form.meanings = [...new Set([...lines(form.meanings), ...meanings])].join("\n");
};

async function lookup(word: AdminWord) {
  lookupError.value = null;
  busy.value = true;
  try {
    const entry = await api.lookupWord(language.value, form.lookup, word.pos);
    form.meanings = entry.meanings.join("\n");
    // Die Lesung gehört nur dann zum Wort, wenn es dieselbe Schreibweise ist
    if (entry.reading && form.lookup.trim() === (correction.value?.baseForm ?? word.baseForm)) form.reading = entry.reading;
  } catch (e) {
    lookupError.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

/** Übersetzt auch die Beispielsätze und öffnet das Formular mit den Bedeutungen. Gespeichert werden sie erst, wenn der Admin sie bestätigt. */
const translate = (word: AdminWord) =>
  run(async () => {
    translating.value = word.id;
    try {
      const { meanings, examples } = await api.translateWord(word.id);
      sentences.set(word.id, examples);
      if (editing.value !== word.id) edit(word);
      form.meanings = meanings.join("\n");
    } finally {
      translating.value = null;
    }
  });

/** Zuletzt gezeigte Stelle je Wort, damit beim nächsten Klick eine andere kommt */
const shownScene = new Map<number, number>();
const showScene = (word: AdminWord) =>
  run(async () => {
    const example = await api.wordScene(word.id, shownScene.get(word.id));
    shownScene.set(word.id, example.subtitleId);
    const scene = sceneOf(example);
    if (scene) playScene(scene);
  });

/** Trägt geänderte Wörter in die Liste ein oder nimmt sie heraus, wenn sie nicht mehr hineingehören. */
function update(changed: AdminWord) {
  if (!words.value.some((w) => w.id === changed.id)) return;
  if (filter.value === "attention" && changed.meanings.length && !changed.reports.length) drop([changed.id]);
  else if (page.value) page.value = { ...page.value, words: words.value.map((w) => (w.id === changed.id ? changed : w)) };
}

const dismiss = (word: AdminWord) =>
  run(async () => {
    await api.dismissReports(word.id);
    update({ ...word, reports: [] });
    await refreshCounts();
  });

const save = (word: AdminWord) =>
  run(async () => {
    const meanings = lines(form.meanings);
    const reading = form.reading.trim() || null;
    if (correction.value) {
      const { moved, word: left, target } = await api.correctWord(word.id, { ...correction.value, reading, meanings });
      editing.value = null;
      if (left) update(left);
      else drop([word.id]);
      if (target.id !== left?.id) update(target);
      await refreshCounts();
      const changed = t("{n} place changed to {word}.|{n} places changed to {word}.", { n: moved, word: target.baseForm });
      const rest = left && left.id !== target.id ? t("{word} still has {n} place.|{word} still has {n} places.", { word: word.baseForm, n: left.occurrenceCount }) : "";
      return [changed, rest].filter(Boolean).join(" ");
    }
    await api.updateWord(word.id, { reading, meanings });
    editing.value = null;
    update({ ...word, reading, meanings, reports: [] });
    await refreshCounts();
    return t("{word} saved.", { word: word.baseForm });
  });

const parts = ({ text, positionStart, positionEnd }: Pick<TranslatedExample, "text" | "positionStart" | "positionEnd">) => [
  text.slice(0, positionStart),
  text.slice(positionStart, positionEnd),
  text.slice(positionEnd),
];

onMounted(() => run(() => load()));
onMounted(async () => {
  canTranslate.value = (await api.features().catch(() => null))?.translation ?? false;
});
</script>

<template>
  <section class="card word-manager">
    <h2>{{ t("Words") }}</h2>
    <LanguageTabs v-model="language" :label="t('Language of the words')" />
    <div class="subtitle-sources" role="group" :aria-label="t('Which words')">
      <button
        v-for="entry in filters"
        :key="entry.id"
        type="button"
        :class="{ active: filter === entry.id }"
        :aria-pressed="filter === entry.id"
        @click="filter = entry.id"
      >
        {{ t(entry.label) }}<template v-if="page"> ({{ formatNumber(page.counts[entry.id]) }})</template>
      </button>
    </div>
    <p class="muted">
      {{ t(hints[filter]) }}
      <template v-if="filter === 'attention' && !canTranslate">
        <TextWith text="To get suggestions, set up {link}."><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'translation' } }">DeepL</RouterLink></template></TextWith>
      </template>
    </p>

    <ProcessWords v-if="filter !== 'removed'" :language="language" :can-translate="canTranslate" @done="reset" />
    <WordTransfer @done="reset" />

    <div class="word-bar">
      <input v-model="search" type="search" :placeholder="language === 'ja' ? t('Search (word, reading, meaning)') : t('Search (word, meaning)')" :aria-label="t('Search words')" />
      <label class="check"><input type="checkbox" :checked="allSelected" :disabled="!words.length" @change="toggleAll" /> {{ t("Select all shown") }}</label>
      <button
        type="button"
        :class="{ danger: filter !== 'removed' }"
        :disabled="busy || !selected.size"
        @click="setRemoved([...selected], filter !== 'removed')"
      >
        {{ filter === "removed" ? t("Restore selected") : t("Remove selected") }}<template v-if="selected.size"> ({{ selected.size }})</template>
      </button>
    </div>

    <p v-if="message" class="success" role="status">{{ message }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="page && !words.length" class="muted">
      {{ search.trim() ? t("No words found.") : filter === "attention" ? t("Nothing to do, every word has a meaning and nobody reported a mistake.") : t("No words here.") }}
    </p>

    <ul class="user-list">
      <li v-for="word in words" :key="word.id">
        <div class="word-row">
          <input type="checkbox" :checked="selected.has(word.id)" :aria-label="t('Select {word}', { word: word.baseForm })" @change="toggle(word.id)" />
          <div>
            <strong :lang="language">{{ word.baseForm }}</strong>
            <span v-if="word.reading" :lang="language">（{{ word.reading }}）</span>
            <span class="muted"> {{ posLabels[word.pos] ? t(posLabels[word.pos]) : word.pos.toLowerCase() }} · {{ word.occurrenceCount }}×</span>
            <p>{{ word.meanings.join(", ") || t("No meaning") }}</p>
            <p v-if="word.example" class="muted" :lang="language">
              {{ parts(word.example)[0] }}<mark>{{ parts(word.example)[1] }}</mark>{{ parts(word.example)[2] }}
            </p>
            <template v-for="(example, i) in sentences.get(word.id)" :key="example.text">
              <!-- Der erste Satz steht schon da -->
              <p v-if="i" class="muted" :lang="language">
                {{ parts(example)[0] }}<mark>{{ parts(example)[1] }}</mark>{{ parts(example)[2] }}
              </p>
              <p><TranslatedSentence :translation="example" /></p>
            </template>
            <div v-for="report in word.reports" :key="report.id" class="word-report">
              <TextWith text="{bold} (reported by {user})" :values="{ user: report.user }"><template #bold><strong>{{ t(reasonLabels[report.reason]) }}</strong></template></TextWith><template v-if="report.note">: {{ report.note }}</template>
              <p v-if="report.example && report.example.occurrenceId !== word.example?.occurrenceId" class="muted" :lang="language">
                {{ parts(report.example)[0] }}<mark>{{ parts(report.example)[1] }}</mark>{{ parts(report.example)[2] }}
              </p>
              <p v-if="report.example && parts(report.example)[1] !== word.baseForm" class="muted">
                {{ t("Reported in the form {form}. All forms of {word} are listed here together.", { form: parts(report.example)[1], word: word.baseForm }) }}
              </p>
            </div>
          </div>
          <div class="user-actions">
            <button v-if="canPlay && word.hasScene" type="button" :disabled="busy" :title="t('Play a scene with this word, a different one each time')" @click="showScene(word)">
              ▶ {{ t("Scene") }}
            </button>
            <button v-if="canTranslate && !word.removed && !word.meanings.length" type="button" :disabled="busy" :title="t('Translate the word in its sentences with DeepL')" @click="translate(word)">
              {{ translating === word.id ? t("Translating …") : t("Translate") }}
            </button>
            <button v-if="word.reports.length" type="button" :disabled="busy" :title="t('Nothing to change, close the report')" @click="dismiss(word)">{{ t("Dismiss report") }}</button>
            <button v-if="!word.removed" type="button" :disabled="busy" :aria-expanded="editing === word.id" @click="edit(word)">
              {{ editing === word.id ? t("Cancel") : t("Edit") }}
            </button>
            <button type="button" :class="{ danger: !word.removed }" :disabled="busy" @click="setRemoved([word.id], !word.removed)">
              {{ word.removed ? t("Restore") : t("Remove") }}
            </button>
          </div>
        </div>
        <form v-if="editing === word.id" class="stack" @submit.prevent="save(word)">
          <WordCorrection
            :word="word"
            :language="language"
            :pos-labels="posLabels"
            @change="(next, ready) => correct(next, ready, word)"
            @suggest="(entry) => suggest(entry ?? word)"
            @add="addMeanings"
          />
          <label v-if="language === 'ja'">
            {{ t("Reading") }}
            <input v-model="form.reading" :lang="language" maxlength="100" />
          </label>
          <label>
            {{ t("Meanings (one per line)") }}
            <textarea v-model="form.meanings" rows="4" />
          </label>
          <label>
            {{ t("Take the meanings from this dictionary entry") }}
            <span class="lookup">
              <input v-model="form.lookup" :lang="language" maxlength="100" @keydown.enter.prevent="lookup(word)" />
              <button type="button" :disabled="busy || !form.lookup.trim()" @click="lookup(word)">{{ t("Look up") }}</button>
            </span>
          </label>
          <p v-if="lookupError" class="error" role="alert">{{ lookupError }}</p>
          <button type="submit" class="primary" :disabled="busy || !correctionReady">{{ t("Save") }}</button>
        </form>
      </li>
    </ul>
    <button v-if="page && words.length < page.total" type="button" :disabled="busy" @click="run(() => load(words.length))">
      {{ t("Show more ({left} left)", { left: page.total - words.length }) }}
    </button>
  </section>
</template>
