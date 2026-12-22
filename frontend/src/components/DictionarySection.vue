<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { api, type DictionaryStatus } from "../api/client";
import { refreshDueCounts } from "../settings";

/** Wörterbuch installieren. Der Server arbeitet im Hintergrund, die Seite fragt den Stand ab. */
const status = ref<DictionaryStatus | null>(null);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;

const number = (value: number) => value.toLocaleString("en-US");
const withMeaning = computed(() => (status.value ? status.value.words.total - status.value.words.withoutMeaning : 0));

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

async function install() {
  error.value = null;
  try {
    status.value = await api.installDictionary();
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
    <h2>Dictionary</h2>
    <p class="muted">
      Meanings come from the free dictionaries JMdict (words) and JMnedict (names). Words without a meaning cannot be learned.
    </p>
    <template v-if="status">
      <p>
        {{ status.installed ? "The dictionary is installed." : "No dictionary is installed." }}
        <template v-if="status.words.total">
          {{ number(withMeaning) }} of {{ number(status.words.total) }} imported words have a meaning.
        </template>
      </p>
      <div v-if="status.running" class="dictionary-progress" role="status">
        <span>{{ status.running.step }} … {{ status.running.percent }}%</span>
        <progress :value="status.running.percent" max="100" />
      </div>
      <button v-else type="button" :class="{ primary: !status.installed }" @click="install">
        {{ status.installed ? "Update dictionary" : "Download dictionary" }} (about 40 MB)
      </button>
      <p v-if="status.error" class="error" role="alert">{{ status.error }}</p>
    </template>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="muted hint">
      JMdict and JMnedict belong to the
      <a href="https://www.edrdg.org/" target="_blank" rel="noopener noreferrer">Electronic Dictionary Research and Development Group</a>
      and are used under its licence. The download comes from
      <a href="https://github.com/scriptin/jmdict-simplified" target="_blank" rel="noopener noreferrer">jmdict-simplified</a> on GitHub.
    </p>
  </section>
</template>
