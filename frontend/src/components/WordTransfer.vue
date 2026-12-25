<script setup lang="ts">
import { ref, shallowRef } from "vue";

import { api, type Media, type StudyTarget, type WordImportResult } from "../api/client";
import { fileNamePart, saveFile, today } from "../save-file";
import { refreshDueCounts } from "../settings";
import ExportScope from "./ExportScope.vue";
import WordImportPreview from "./WordImportPreview.vue";
import TextWith from "./TextWith.vue";
import { t } from "../i18n";

/** Wörter mit Bedeutungen und Sätzen als Datei sichern und eine Datei mit Korrekturen einspielen, nach einer Vorschau. */
const emit = defineEmits<{ done: [] }>();

const busy = ref<"export" | "check" | "import" | null>(null);
const error = ref<string | null>(null);
const file = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
/** Vorschau, nach dem Übernehmen das Ergebnis */
const result = ref<WordImportResult | null>(null);
/** Wörter, die danach immer noch auf eine KI warten. Eine Korrekturdatei nennt nur, was sich ändert. */
const stillWaiting = ref(0);

async function run(what: NonNullable<typeof busy.value>, action: () => Promise<void>) {
  busy.value = what;
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

const media = shallowRef<Omit<Media, "progress">[]>([]);
const scope = ref<StudyTarget | null>(null);
const scopeName = ref<string | null>(null);
async function loadMedia(event: Event) {
  // Ohne die Titel geht immer noch der Export von allem
  if ((event.target as HTMLDetailsElement).open) media.value = await api.adminMedia().catch(() => media.value);
}

const exportWords = () =>
  run("export", async () => saveFile(await api.exportWords(scope.value), `watchabulary-words${fileNamePart(scopeName.value)}-${today()}.json.gz`));

function choose(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
  result.value = null;
  error.value = null;
}

const check = () =>
  run("check", async () => {
    result.value = await api.importWords(file.value!, false);
  });

const apply = () =>
  run("import", async () => {
    result.value = await api.importWords(file.value!, true);
    stillWaiting.value = (await api.aiWords().catch(() => [])).reduce((sum, entry) => sum + entry.words, 0);
    clear();
    await refreshDueCounts().catch(() => {});
    emit("done");
  });

function clear() {
  file.value = null;
  if (fileInput.value) fileInput.value.value = "";
}
function cancel() {
  clear();
  result.value = null;
}

</script>

<template>
  <details class="word-transfer" @toggle="loadMedia">
    <summary>{{ t("Export and import words") }}</summary>
    <p class="muted">{{ t("The export contains the words with their meanings and sentences, but no accounts and no learning progress. Keep it before larger changes: importing it later brings the old meanings back.") }}</p>
    <div v-if="media.length" class="stack">
      <ExportScope v-model="scope" :media="media" :disabled="busy !== null" @named="scopeName = $event" />
    </div>
    <button type="button" :disabled="busy !== null" @click="exportWords">{{ busy === "export" ? t("Preparing …") : t("Export words") }}</button>

    <form class="stack" @submit.prevent="check">
      <label>
        {{ t("Import an export or a file with corrections") }}
        <input ref="fileInput" type="file" accept=".gz,.json" :disabled="busy !== null" @change="choose" />
      </label>
      <button v-if="!result || result.applied" type="submit" :disabled="busy !== null || !file">{{ busy === "check" ? t("Checking …") : t("Show changes") }}</button>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <WordImportPreview v-if="result" :result="result" :busy="busy !== null" :importing="busy === 'import'" @apply="apply" @cancel="cancel" />
    <p v-if="result?.applied && stillWaiting" class="muted">
      {{ t("{n} word is still waiting for the AI.|{n} words are still waiting for the AI.", { n: stillWaiting }) }}
      <TextWith text="If this file was a check of all words of a title, mark the rest as checked under {link}."><template #link><RouterLink :to="{ name: 'settings', params: { section: 'import' } }">{{ t("Import##section") }}</RouterLink></template></TextWith>
    </p>
  </details>
</template>
