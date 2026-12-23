<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";

import { ankiMediaFileUrl, api, countLabel, type AnkiMediaExport, type AnkiWords } from "../api/client";
import { authConfig } from "../auth";
import { saveFile, today } from "../save-file";
import TextWith from "./TextWith.vue";
import { formatNumber, serverText, t } from "../i18n";

const words = ref<AnkiWords>("all");
const audio = ref(false);
const image = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);

/** Export mit Ton und Bild auf dem Server, läuft weiter, auch wenn man die Seite verlässt */
const media = ref<AnkiMediaExport | null>(null);
/** Hat ein Admin Ton und Bild für dieses Konto erlaubt? */
const mediaAllowed = ref(false);
const running = computed(() => media.value?.state === "running");
let timer: ReturnType<typeof setTimeout> | undefined;
let unmounted = false;

const megabytes = (bytes: number) => `${formatNumber(bytes / 1_000_000, { maximumFractionDigits: 1 })} MB`;

/** Fehlt etwas in der Datei, und warum */
const gaps = computed(() => {
  if (!media.value) return "";
  const { withoutVideo, missing } = media.value;
  return [
    withoutVideo && t("{n} word without a video for the example sentence.|{n} words without a video for the example sentence.", { n: withoutVideo }),
    missing && t("Jellyfin delivered nothing for {n} scene.|Jellyfin delivered nothing for {n} scenes.", { n: missing }),
  ]
    .filter(Boolean)
    .join(" ");
});

function startDownload() {
  const link = document.createElement("a");
  link.href = ankiMediaFileUrl;
  link.download = "";
  link.click();
}

function schedule() {
  clearTimeout(timer);
  if (running.value && !unmounted) timer = setTimeout(refresh, 2000);
}

async function refresh() {
  const wasRunning = running.value;
  try {
    ({ allowed: mediaAllowed.value, export: media.value } = await api.ankiMediaExport());
    if (wasRunning && !unmounted) {
      if (media.value?.state === "done") startDownload();
      if (!media.value) error.value = t("The export was interrupted. Please start it again.");
    }
  } catch {
    // Kurz ohne Verbindung, der Export läuft weiter
  }
  schedule();
}

async function run(action: () => Promise<void>) {
  busy.value = true;
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

const start = () =>
  run(async () => {
    if (!audio.value && !image.value) return saveFile(await api.exportAnki(words.value), `watchabulary-${today()}.apkg`);
    media.value = await api.startAnkiMediaExport({ words: words.value, audio: audio.value, image: image.value });
    schedule();
  });

const discard = () =>
  run(async () => {
    clearTimeout(timer);
    await api.discardAnkiMediaExport();
    media.value = null;
  });

onMounted(refresh);
onUnmounted(() => {
  unmounted = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="card">
    <h2>Anki</h2>
    <p class="muted">
      {{ t("Your trainer as an Anki deck, with reading, meaning and an example sentence. To keep the review dates, tick “Import any learning progress” when importing in Anki. Exporting again later updates the same cards.") }}
    </p>
    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="media?.state === 'failed'" class="error">{{ t("The export failed: {error}", { error: serverText(media.error ?? "") }) }}</p>

    <div v-if="media && running" class="dictionary-progress" role="status">
      <span>{{ t("Collecting scenes: {done} of {total} ({size})", { done: media.done, total: media.total, size: megabytes(media.bytes) }) }}</span>
      <progress :value="media.done" :max="media.total || 1" :aria-label="t('Anki export')" />
      <span class="muted">{{ t("You can leave this page and come back later.") }}</span>
      <div><button type="button" :disabled="busy" @click="discard">{{ t("Cancel") }}</button></div>
    </div>

    <template v-else>
      <div v-if="media?.state === 'done'" class="success" role="status">
        {{ t("Your deck is ready.") }} {{ gaps }}
        <a class="success-link" :href="ankiMediaFileUrl" download>{{ t("Download deck ({size})", { size: megabytes(media.bytes) }) }}</a>
        ·
        <button type="button" class="link" :disabled="busy" @click="discard">{{ t("Delete from server") }}</button>
      </div>
      <form class="stack" @submit.prevent="start">
        <label>
          {{ t("Words") }}
          <select v-model="words">
            <option value="all">{{ t("All words in the trainer") }}</option>
            <option value="started">{{ t("Only words I have already studied") }}</option>
          </select>
        </label>
        <template v-if="authConfig.jellyfin?.connected && mediaAllowed">
          <label class="check"><input v-model="audio" type="checkbox" /> {{ t("Add the sound of the example sentence") }}</label>
          <label class="check"><input v-model="image" type="checkbox" /> {{ t("Add an image of the scene") }}</label>
          <p v-if="audio || image" class="muted">
            {{ t("Each sentence takes about a second to prepare and makes the file up to 0.1 MB larger. Later exports without sound and images remove them from the cards again.") }}
          </p>
        </template>
        <button type="submit" :disabled="busy">{{ busy ? t("Preparing …") : t("Export to Anki") }}</button>
      </form>
    </template>
  </section>
</template>
