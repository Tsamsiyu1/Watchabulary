<script setup lang="ts">
import { ref } from "vue";

import { api, type RestoreMode, type RestoreResult } from "../api/client";
import { saveFile, today } from "../save-file";
import { loadSettings } from "../settings";
import { t } from "../i18n";

const busy = ref<"backup" | "restore" | null>(null);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const mode = ref<RestoreMode>("merge");
const file = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const confirmed = ref(false);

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

const downloadBackup = () =>
  run("backup", async () => {
    saveFile(await api.downloadBackup(), `watchabulary-backup-${today()}.json.gz`);
    return null;
  });

function describe(result: RestoreResult): string {
  const parts = [
    t("{n} word restored.|{n} words restored.", { n: result.restored }),
    t("{n} review restored.|{n} reviews restored.", { n: result.reviews }),
  ];
  if (result.lists) parts.push(t("{n} vocabulary list restored.|{n} vocabulary lists restored.", { n: result.lists }));
  if (result.kept) parts.push(t("{n} word was studied more recently and stayed as it is.|{n} words were studied more recently and stayed as they are.", { n: result.kept }));
  if (result.skipped) {
    parts.push(t("{n} word is unknown on this server. Restore again once the episodes are imported.|{n} words are unknown on this server. Restore again once the episodes are imported.", { n: result.skipped }));
  }
  if (result.missingMedia.length) {
    parts.push(t("Not in the library: {titles}. After importing, press “+ Study” there or restore again.", { titles: result.missingMedia.join(", ") }));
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
    <h2>{{ t("Backup") }}</h2>
    <p class="muted">
      {{ t("Your learning progress, review history, vocabulary lists, settings and the series you study in one file. Subtitles and your password are not included.") }}
    </p>
    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>
    <button type="button" :disabled="busy !== null" @click="downloadBackup">{{ busy === "backup" ? t("Preparing …") : t("Download backup") }}</button>

    <form class="stack restore" @submit.prevent="restore">
      <label>
        {{ t("Restore from file") }}
        <input ref="fileInput" type="file" accept=".gz,.json" required @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" />
      </label>
      <label>
        {{ t("Current progress") }}
        <select v-model="mode">
          <option value="merge">{{ t("Combine, the more recent state of each word wins") }}</option>
          <option value="replace">{{ t("Replace with the backup") }}</option>
        </select>
      </label>
      <label v-if="mode === 'replace'" class="check">
        <input v-model="confirmed" type="checkbox" required />
        {{ t("Delete my current progress and vocabulary lists. This cannot be undone.") }}
      </label>
      <button type="submit" :disabled="busy !== null || !file">{{ busy === "restore" ? t("Restoring …") : t("Restore") }}</button>
    </form>
  </section>
</template>
