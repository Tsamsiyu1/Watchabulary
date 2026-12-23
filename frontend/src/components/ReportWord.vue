<script setup lang="ts">
import { computed, ref } from "vue";

import { api, type ReportReason, type ReviewExample } from "../api/client";
import { learningLanguage } from "../settings";
import ModalDialog from "./ModalDialog.vue";
import { t, type MessageKey } from "../i18n";

/** Auf der Lernkarte: dem Admin melden, dass mit dem Wort etwas nicht stimmt. */
const props = defineProps<{ progressId: number; word: string; example?: ReviewExample }>();

const reasons = computed<{ id: ReportReason; label: MessageKey }[]>(() => [
  { id: "meaning", label: "The translation is wrong" },
  { id: "word", label: "The word is wrong or cut off" },
  // Lesungen gibt es nur im Japanischen
  ...(learningLanguage.value === "ja" ? [{ id: "reading" as const, label: "The reading is wrong" as const }] : []),
  { id: "other", label: "Something else" },
]);

const open = ref(false);
const sent = ref(false);
const busy = ref(false);
const reason = ref<ReportReason | null>(null);
const note = ref("");
const error = ref<string | null>(null);

async function send() {
  if (!reason.value) return;
  busy.value = true;
  error.value = null;
  try {
    await api.reportWord(props.progressId, reason.value, note.value.trim(), props.example);
    sent.value = true;
    open.value = false;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <!-- Tasten gelten hier dem Fenster, nicht der Karte -->
  <div class="report-word" @keydown.stop>
    <p v-if="sent" class="muted" role="status">{{ t("Reported. An admin will take a look.") }}</p>
    <button v-else type="button" @click="open = true">{{ t("Report") }}</button>
    <ModalDialog v-if="open" :title="t('Report {word}', { word })" small @close="open = false">
      <form class="stack" @submit.prevent="send">
        <fieldset>
          <legend>{{ t("What is wrong?") }}</legend>
          <label v-for="entry in reasons" :key="entry.id" class="check">
            <input v-model="reason" type="radio" name="report-reason" :value="entry.id" required />
            {{ t(entry.label) }}
          </label>
        </fieldset>
        <label>
          {{ t("Note (optional)") }}
          <textarea v-model="note" rows="2" maxlength="500" />
        </label>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div class="user-actions">
          <button type="submit" class="primary" :disabled="busy || !reason">{{ t("Send report") }}</button>
          <button type="button" :disabled="busy" @click="open = false">{{ t("Cancel") }}</button>
        </div>
      </form>
    </ModalDialog>
  </div>
</template>
