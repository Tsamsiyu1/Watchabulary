<script setup lang="ts">
import { ref } from "vue";

import { api, type AnkiWords, type RestoreMode, type RestoreResult } from "../api/client";
import { loadSettings } from "../settings";

const busy = ref<"backup" | "restore" | "anki" | null>(null);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const mode = ref<RestoreMode>("merge");
const file = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const confirmed = ref(false);
const words = ref<AnkiWords>("all");

async function run(what: NonNullable<typeof busy.value>, action: () => Promise<string | null>) {
  busy.value = what;
  message.value = null;
  error.value = null;
  try {
    message.value = await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

/** Datum in Ortszeit für den Dateinamen */
const today = () => new Date().toLocaleDateString("sv-SE");

function saveFile(content: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const downloadBackup = () =>
  run("backup", async () => {
    saveFile(await api.downloadBackup(), `watchabulary-backup-${today()}.json.gz`);
    return null;
  });

const exportAnki = () =>
  run("anki", async () => {
    saveFile(await api.exportAnki(words.value), `watchabulary-${today()}.apkg`);
    return null;
  });

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

function describe(result: RestoreResult): string {
  const parts = [`${count(result.restored, "word", "words")} and ${count(result.reviews, "review", "reviews")} restored.`];
  if (result.lists) parts.push(`${count(result.lists, "vocabulary list", "vocabulary lists")} restored.`);
  if (result.kept) parts.push(`${count(result.kept, "word was", "words were")} studied more recently and stayed as they are.`);
  if (result.skipped) parts.push(`${count(result.skipped, "word is", "words are")} unknown on this server. Restore again once the episodes are imported.`);
  if (result.missingMedia.length) {
    parts.push(`Not in the library: ${result.missingMedia.join(", ")}. After importing, press “+ Study” there or restore again.`);
  }
  return parts.join(" ");
}

const restore = () =>
  run("restore", async () => {
    const result = await api.restoreBackup(file.value!, mode.value);
    file.value = null;
    confirmed.value = false;
    if (fileInput.value) fileInput.value.value = "";
    await loadSettings();
    return describe(result);
  });
</script>

<template>
  <section class="card">
    <h2>Backup</h2>
    <p class="muted">
      Your learning progress, review history, vocabulary lists, settings and the series you study in one file. Subtitles and your password are not
      included.
    </p>
    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>
    <button type="button" :disabled="busy !== null" @click="downloadBackup">{{ busy === "backup" ? "Preparing …" : "Download backup" }}</button>

    <form class="stack restore" @submit.prevent="restore">
      <label>
        Restore from file
        <input ref="fileInput" type="file" accept=".gz,.json" required @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" />
      </label>
      <label>
        Current progress
        <select v-model="mode">
          <option value="merge">Combine, the more recent state of each word wins</option>
          <option value="replace">Replace with the backup</option>
        </select>
      </label>
      <label v-if="mode === 'replace'" class="check">
        <input v-model="confirmed" type="checkbox" required />
        Delete my current progress and vocabulary lists. This cannot be undone.
      </label>
      <button type="submit" :disabled="busy !== null || !file">{{ busy === "restore" ? "Restoring …" : "Restore" }}</button>
    </form>
  </section>

  <section class="card">
    <h2>Anki</h2>
    <p class="muted">
      Your trainer as an Anki deck, with reading, meaning and an example sentence. To keep the review dates, tick “Import any learning progress”
      when importing in Anki. Exporting again later updates the same cards.
    </p>
    <form class="stack" @submit.prevent="exportAnki">
      <label>
        Words
        <select v-model="words">
          <option value="all">All words in the trainer</option>
          <option value="started">Only words I have already studied</option>
        </select>
      </label>
      <button type="submit" :disabled="busy !== null">{{ busy === "anki" ? "Preparing …" : "Export to Anki" }}</button>
    </form>
  </section>
</template>
