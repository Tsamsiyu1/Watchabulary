<script setup lang="ts">
import type { WordImportChange, WordImportResult, WordSkipReason } from "../api/client";
import { formatNumber, t, type MessageKey } from "../i18n";

/** Was ein Import von Wörtern ändert: erst als Vorschau mit Knopf zum Übernehmen, danach das Ergebnis. */
defineProps<{ result: WordImportResult; busy: boolean; importing: boolean }>();
const emit = defineEmits<{ apply: []; cancel: [] }>();

const reasons: Record<WordSkipReason, MessageKey> = {
  unknown: "{n} word does not exist on this server.|{n} words do not exist on this server.",
  changed: "{n} word was changed in the meantime and stays as it is.|{n} words were changed in the meantime and stay as they are.",
  notNew: "{n} word is not one of the new words and stays as it is.|{n} words are not among the new words and stay as they are.",
  invalid: "{n} word was not answered completely and keeps waiting.|{n} words were not answered completely and keep waiting.",
  places: "{n} place was not found in the sentences.|{n} places were not found in the sentences.",
};
const reasonIds = Object.keys(reasons) as WordSkipReason[];

const hasChanges = (r: WordImportResult) => r.changed + r.removed + r.restored + r.moved > 0;
/** Auch Antworten, die nichts ändern, müssen übernommen werden, sonst warten die Wörter weiter auf die KI */
const canApply = (r: WordImportResult) => !r.applied && (hasChanges(r) || Boolean(r.answered));

function summary(r: WordImportResult): string {
  const parts = [
    r.changed && t("{n} word with a new reading or meaning|{n} words with a new reading or meaning", { n: r.changed }),
    r.moved && t("{n} place assigned to another word|{n} places assigned to another word", { n: r.moved }),
    r.removed && t("{n} word removed|{n} words removed", { n: r.removed }),
    r.restored && t("{n} word restored|{n} words restored", { n: r.restored }),
    r.answered && t("{n} new word checked|{n} new words checked", { n: r.answered }),
  ].filter(Boolean);
  return parts.join(", ");
}

const list = (texts: string[]) => texts.join(", ") || "–";
const skippedNames = (r: WordImportResult, reason: WordSkipReason) => [...new Set(r.skippedWords.filter((word) => word.reason === reason).map((word) => word.baseForm))].join(", ");
const total = (r: WordImportResult) => Math.max(r.changes.length, r.changed);

const labels: Record<Exclude<WordImportChange["action"], "change" | "reassign">, MessageKey> = { remove: "is removed", restore: "is restored" };
</script>

<template>
  <div class="word-import" role="status">
    <p v-if="result.applied" class="success">{{ t("Imported: {summary}.", { summary: summary(result) }) }}</p>
    <p v-else-if="canApply(result)"><strong>{{ summary(result) }}</strong></p>
    <p v-else>{{ t("This file changes nothing.") }}</p>

    <template v-for="reason in reasonIds" :key="reason">
      <p v-if="result.skipped[reason]" class="muted">{{ t(reasons[reason], { n: result.skipped[reason] }) }} <span class="skipped-words">{{ skippedNames(result, reason) }}</span></p>
    </template>

    <template v-if="canApply(result)">
      <p class="muted">{{ t("Nothing is saved yet. The changes apply to everyone, everyone's learning progress is kept.") }}</p>
      <div class="user-actions">
        <button type="button" class="primary" :disabled="busy" @click="emit('apply')">{{ importing ? t("Importing …") : t("Apply changes") }}</button>
        <button type="button" :disabled="busy" @click="emit('cancel')">{{ t("Cancel") }}</button>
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
</template>
