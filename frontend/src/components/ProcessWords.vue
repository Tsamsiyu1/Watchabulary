<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";

import { api, type ProcessingStatus } from "../api/client";
import type { LearningLanguage } from "../languages";
import TextWith from "./TextWith.vue";
import { formatDate, formatPercent, serverText, t } from "../i18n";

/** Alle Wörter noch einmal prüfen. Der Server arbeitet im Hintergrund, vor dem Start steht hier, was es bei DeepL kostet. */
const props = defineProps<{ language: LearningLanguage; canTranslate: boolean }>();
const emit = defineEmits<{ done: [] }>();

const status = ref<ProcessingStatus | null>(null);
const asking = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let left = false;

const time = (iso: string) => formatDate(iso, { hour: "2-digit", minute: "2-digit" });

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
    // Den neuen Versuch mitbekommen, solange die Seite offen ist
    else if (next.waiting) timer = setTimeout(load, Math.max(2000, new Date(next.waiting.until).getTime() - Date.now() + 2000));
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
      <span>{{ serverText(status.running.step) }} … {{ formatPercent(status.running.percent) }}</span>
      <progress :value="status.running.percent" max="100" />
    </div>
    <template v-else-if="asking && status?.estimate">
      <p>
        {{ t("This looks up every word in the dictionary again. Words and meanings you changed, and everyone's progress, stay as they are.") }}
        <template v-if="!status.estimate.words">{{ t("Every word has a meaning, so nothing needs to be translated.") }}</template>
        <template v-else-if="canTranslate">
          <TextWith
            text="DeepL then translates {n} word without a meaning together with its sentence, {cost}.|DeepL then translates {n} words without a meaning together with their sentences, {cost}."
            :values="{ n: status.estimate.words }"
          >
            <template #cost>
              <strong>{{ t("up to {n} character|up to {n} characters", { n: status.estimate.characters }) }}</strong>
              <template v-if="status.usage && status.usage.left !== null">{{ " " }}{{ t("of the {left} you have left", { left: status.usage.left }) }}</template>
            </template>
          </TextWith>
          {{ t("If both agree, the meaning is saved. Otherwise the word stays under “Needs attention”.") }}
        </template>
        <template v-else>{{ t("Set up DeepL to also translate {n} word without a meaning.|Set up DeepL to also translate {n} words without a meaning.", { n: status.estimate.words }) }}</template>
      </p>
      <p v-if="canTranslate && status.usage && status.usage.left !== null && status.estimate.characters > status.usage.left" class="error">
        {{ t("That is more than your quota. It pauses when the quota is used up and continues by itself when there is some again.") }}
      </p>
      <div class="user-actions">
        <button type="button" class="primary" :disabled="busy" @click="start">{{ t("Start") }}</button>
        <button type="button" @click="asking = false">{{ t("Cancel") }}</button>
      </div>
    </template>
    <button v-else type="button" :disabled="busy" @click="ask">{{ t("Process all words again") }}</button>
    <template v-if="status && !status.running && !asking">
      <template v-if="status.error">
        <p class="error" role="alert">{{ serverText(status.error.replace(/ Try again in a moment\.$/, "")) }}</p>
        <p class="muted">
          <template v-if="status.waiting">{{ t("{n} word left without a meaning. It continues by itself at {time}.|{n} words left without a meaning. It continues by itself at {time}.", { n: status.waiting.words, time: time(status.waiting.until) }) }}</template>
          {{ t("Everything translated so far is saved and not paid for twice.") }}
        </p>
      </template>
      <p v-else-if="status.result" class="muted" role="status">
        {{ t("{n} word got a meaning.|{n} words got a meaning.", { n: status.result.found }) }}
        {{ t("{n} still has none.|{n} still have none.", { n: status.result.left }) }}
      </p>
    </template>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </div>
</template>
