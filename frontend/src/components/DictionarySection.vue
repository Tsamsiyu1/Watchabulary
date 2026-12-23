<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { api, type DictionaryStatus } from "../api/client";
import { languageNames, type LearningLanguage } from "../languages";
import { activeLanguages, refreshDueCounts } from "../settings";

/** Wörterbücher installieren, je Lernsprache eins. Der Server arbeitet im Hintergrund, die Seite fragt den Stand ab. */
const status = ref<DictionaryStatus | null>(null);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;

const number = (value: number) => value.toLocaleString("en-US");
const dictionaries: { language: LearningLanguage; source: string; size: string }[] = [
  { language: "ja", source: "JMdict (words) and JMnedict (names), English and German, and KANJIDIC2 (kanji), English", size: "about 40 MB" },
  { language: "en", source: "WikDict, German", size: "about 23 MB" },
];
const rows = computed(() =>
  status.value ? dictionaries.filter((entry) => activeLanguages.value.includes(entry.language)).map((entry) => ({ ...entry, ...status.value!.languages[entry.language] })) : [],
);

async function load() {
  clearTimeout(timer);
  const wasRunning = Boolean(status.value?.running);
  try {
    status.value = await api.dictionaryStatus();
    error.value = null;
    // Jetzt sind Wörter lernbar, die es vorher nicht waren
    if (wasRunning && !status.value.running) await refreshDueCounts();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  if (!left && status.value?.running) timer = setTimeout(load, 1000);
}

async function install(language: LearningLanguage) {
  error.value = null;
  try {
    status.value = await api.installDictionary(language);
    timer = setTimeout(load, 1000);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

onMounted(load);
onBeforeUnmount(() => {
  left = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="card">
    <h2>Dictionaries</h2>
    <p class="muted">
      Meanings come from free dictionaries. Words without a meaning cannot be learned. A dictionary is downloaded as soon as someone
      learns its language or a title in it is imported.
    </p>
    <template v-if="status">
      <div v-for="row in rows" :key="row.language" class="dictionary-row">
        <div>
          <h3>{{ languageNames[row.language] }}</h3>
          <p class="muted">{{ row.source }}</p>
          <p>
            {{ row.installed ? "Installed." : "Not installed." }}
            <template v-if="row.words.total">
              {{ number(row.words.total - row.words.withoutMeaning) }} of {{ number(row.words.total) }} imported words have a meaning.
            </template>
          </p>
        </div>
        <button v-if="!status.running" type="button" :class="{ primary: !row.installed && row.words.total }" @click="install(row.language)">
          {{ row.installed ? "Update" : "Download" }} ({{ row.size }})
        </button>
      </div>
      <div v-if="status.running" class="dictionary-progress" role="status">
        <span>{{ status.running.step }} … {{ status.running.percent }}%</span>
        <progress :value="status.running.percent" max="100" />
      </div>
      <p v-if="status.error" class="error" role="alert">{{ status.error }}</p>
    </template>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="muted hint">
      JMdict, JMnedict and KANJIDIC2 belong to the
      <a href="https://www.edrdg.org/" target="_blank" rel="noopener noreferrer">Electronic Dictionary Research and Development Group</a>
      and are used under its licence. The download comes from
      <a href="https://github.com/scriptin/jmdict-simplified" target="_blank" rel="noopener noreferrer">jmdict-simplified</a> on GitHub.
      <a href="https://www.wikdict.com/" target="_blank" rel="noopener noreferrer">WikDict</a> is made from Wiktionary and is under the licence
      <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>.
      The stroke order of the kanji comes with the app, from <a href="https://kanjivg.tagaini.net" target="_blank" rel="noopener noreferrer">KanjiVG</a> by Ulrich Apel,
      <a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a>.
    </p>
  </section>
</template>
