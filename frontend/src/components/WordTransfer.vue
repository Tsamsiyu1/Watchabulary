<script setup lang="ts">
import { ref } from "vue";

import { api, type WordImportChange, type WordImportResult, type WordSkipReason } from "../api/client";
import { saveFile, today } from "../save-file";
import { refreshDueCounts } from "../settings";
import { formatNumber, t, type MessageKey } from "../i18n";

/** Wörter mit Bedeutungen und Sätzen als Datei sichern und eine Datei mit Korrekturen einspielen, nach einer Vorschau. */
const emit = defineEmits<{ done: [] }>();

const busy = ref<"export" | "check" | "import" | null>(null);
const error = ref<string | null>(null);
const file = ref<File | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
/** Vorschau, nach dem Übernehmen das Ergebnis */
const result = ref<WordImportResult | null>(null);

const reasons: Record<WordSkipReason, MessageKey> = {
  unknown: "{n} word does not exist on this server.|{n} words do not exist on this server.",
  changed: "{n} word was changed in the meantime and stays as it is.|{n} words were changed in the meantime and stay as they are.",
  places: "{n} place was not found in the sentences.|{n} places were not found in the sentences.",
};
const reasonIds = Object.keys(reasons) as WordSkipReason[];

const hasChanges = (r: WordImportResult) => r.changed + r.removed + r.restored + r.moved > 0;

function summary(r: WordImportResult): string {
  const parts = [
    r.changed && t("{n} word with a new reading or meaning|{n} words with a new reading or meaning", { n: r.changed }),
    r.moved && t("{n} place assigned to another word|{n} places assigned to another word", { n: r.moved }),
    r.removed && t("{n} word removed|{n} words removed", { n: r.removed }),
    r.restored && t("{n} word restored|{n} words restored", { n: r.restored }),
  ].filter(Boolean);
  return parts.join(", ");
}

const list = (texts: string[]) => texts.join(", ") || "–";
const skippedNames = (r: WordImportResult, reason: WordSkipReason) => [...new Set(r.skippedWords.filter((word) => word.reason === reason).map((word) => word.baseForm))].join(", ");
const total = (r: WordImportResult) => Math.max(r.changes.length, r.changed);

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

const exportWords = () => run("export", async () => saveFile(await api.exportWords(), `watchabulary-words-${today()}.json.gz`));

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

const labels: Record<Exclude<WordImportChange["action"], "change" | "reassign">, MessageKey> = { remove: "is removed", restore: "is restored" };
</script>

<template>
  <details class="word-transfer">
    <summary>{{ t("Export and import words") }}</summary>
    <p class="muted">{{ t("The export contains all words with their meanings and sentences, but no accounts and no learning progress. Keep it before larger changes: importing it later brings the old meanings back.") }}</p>
    <button type="button" :disabled="busy !== null" @click="exportWords">{{ busy === "export" ? t("Preparing …") : t("Export words") }}</button>

    <form class="stack" @submit.prevent="check">
      <label>
        {{ t("Import an export or a file with corrections") }}
        <input ref="fileInput" type="file" accept=".gz,.json" :disabled="busy !== null" @change="choose" />
      </label>
      <button v-if="!result || result.applied" type="submit" :disabled="busy !== null || !file">{{ busy === "check" ? t("Checking …") : t("Show changes") }}</button>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <div v-if="result" class="word-import" role="status">
      <p v-if="result.applied" class="success">{{ t("Imported: {summary}.", { summary: summary(result) }) }}</p>
      <p v-else-if="hasChanges(result)"><strong>{{ summary(result) }}</strong></p>
      <p v-else>{{ t("This file changes nothing.") }}</p>

      <template v-for="reason in reasonIds" :key="reason">
        <p v-if="result.skipped[reason]" class="muted">{{ t(reasons[reason], { n: result.skipped[reason] }) }} <span class="skipped-words">{{ skippedNames(result, reason) }}</span></p>
      </template>

      <template v-if="!result.applied && hasChanges(result)">
        <p class="muted">{{ t("Nothing is saved yet. The changes apply to everyone, everyone's learning progress is kept.") }}</p>
        <div class="user-actions">
          <button type="button" class="primary" :disabled="busy !== null" @click="apply">{{ busy === "import" ? t("Importing …") : t("Apply changes") }}</button>
          <button type="button" :disabled="busy !== null" @click="cancel">{{ t("Cancel") }}</button>
        </div>
        <ul>
          <li v-for="(change, i) in result.changes" :key="i">
            <strong>{{ change.baseForm }}</strong>
            <template v-if="change.action === 'reassign'"> → <strong>{{ change.target }}</strong> <span class="muted">({{ t("{n} place|{n} places", { n: change.places }) }})</span></template>
            <template v-else-if="change.action !== 'change'"> {{ t(labels[change.action]) }}</template>
            <p v-if="change.reading">{{ t("Reading") }}: <del>{{ change.reading.before ?? "–" }}</del> → <ins>{{ change.reading.after ?? "–" }}</ins></p>
            <p v-if="change.meanings"><del>{{ list(change.meanings.before) }}</del> → <ins>{{ list(change.meanings.after) }}</ins></p>
            <p v-if="change.note" class="muted">{{ change.note }}</p>
          </li>
        </ul>
        <p v-if="total(result) > result.changes.length" class="muted">{{ t("Only the first {n} changes are shown.", { n: formatNumber(result.changes.length) }) }}</p>
      </template>
    </div>
  </details>
</template>
