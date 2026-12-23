<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";

import { api, type ProcessingStatus } from "../api/client";
import type { LearningLanguage } from "../languages";

/** Alle Wörter noch einmal prüfen. Der Server arbeitet im Hintergrund, vor dem Start steht hier, was es bei DeepL kostet. */
const props = defineProps<{ language: LearningLanguage; canTranslate: boolean }>();
const emit = defineEmits<{ done: [] }>();

const status = ref<ProcessingStatus | null>(null);
const asking = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;

const number = (value: number) => value.toLocaleString("en-US");
const words = (value: number) => `${number(value)} ${value === 1 ? "word" : "words"}`;

async function load() {
  clearTimeout(timer);
  const { language } = props;
  const wasRunning = Boolean(status.value?.running);
  busy.value = true;
  try {
    const next = await api.wordProcessing(language);
    if (left || language !== props.language) return;
    status.value = next;
    if (wasRunning && !next.running) emit("done");
    if (next.running) timer = setTimeout(load, 1500);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function ask() {
  error.value = null;
  await load();
  asking.value = !error.value && !status.value?.running;
}

async function start() {
  asking.value = false;
  error.value = null;
  busy.value = true;
  try {
    status.value = await api.processWords(props.language);
    timer = setTimeout(load, 500);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

watch(
  () => props.language,
  () => {
    status.value = null;
    asking.value = false;
    error.value = null;
    void load();
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  left = true;
  clearTimeout(timer);
});
</script>

<template>
  <div class="process-words">
    <div v-if="status?.running" class="dictionary-progress" role="status">
      <span>{{ status.running.step }} … {{ status.running.percent }}%</span>
      <progress :value="status.running.percent" max="100" />
    </div>
    <template v-else-if="asking && status?.estimate">
      <p>
        This looks up every word in the dictionary again. Words and meanings you changed, and everyone's progress, stay as they are.
        <template v-if="!status.estimate.words">Every word has a meaning, so nothing needs to be translated.</template>
        <template v-else-if="canTranslate">
          DeepL then translates {{ words(status.estimate.words) }} without a meaning together with their sentence,
          <strong>up to {{ number(status.estimate.characters) }} characters</strong><template v-if="status.usage">
            of the {{ number(Math.max(0, status.usage.limit - status.usage.used)) }} you have left</template>.
          If both agree, the meaning is saved. Otherwise the word stays under “Needs attention”.
        </template>
        <template v-else>Set up DeepL to also translate {{ words(status.estimate.words) }} without a meaning.</template>
      </p>
      <p v-if="canTranslate && status.usage && status.estimate.characters > status.usage.limit - status.usage.used" class="error">
        That is more than your quota. It stops when the quota is used up, and you can continue later.
      </p>
      <div class="user-actions">
        <button type="button" class="primary" :disabled="busy" @click="start">Start</button>
        <button type="button" @click="asking = false">Cancel</button>
      </div>
    </template>
    <button v-else type="button" :disabled="busy" @click="ask">Process all words again</button>
    <template v-if="status && !status.running && !asking">
      <p v-if="status.result" class="muted" role="status">
        {{ words(status.result.found) }} got a meaning, {{ number(status.result.left) }} still {{ status.result.left === 1 ? "needs" : "need" }} attention.
      </p>
      <p v-if="status.error" class="error" role="alert">Stopped: {{ status.error }}. What was found so far is saved.</p>
    </template>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </div>
</template>
