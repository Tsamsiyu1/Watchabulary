<script setup lang="ts">
import { computed, ref } from "vue";

import { api, type ReportReason, type ReviewExample } from "../api/client";
import { learningLanguage } from "../settings";
import ModalDialog from "./ModalDialog.vue";

/** Auf der Lernkarte: dem Admin melden, dass mit dem Wort etwas nicht stimmt. */
const props = defineProps<{ progressId: number; word: string; example?: ReviewExample }>();

const reasons = computed<{ id: ReportReason; label: string }[]>(() => [
  { id: "meaning", label: "The translation is wrong" },
  { id: "word", label: "The word is wrong or cut off" },
  // Lesungen gibt es nur im Japanischen
  ...(learningLanguage.value === "ja" ? [{ id: "reading" as const, label: "The reading is wrong" }] : []),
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
    <p v-if="sent" class="muted" role="status">Reported. An admin will take a look.</p>
    <button v-else type="button" @click="open = true">Report</button>
    <ModalDialog v-if="open" :title="`Report ${word}`" small @close="open = false">
      <form class="stack" @submit.prevent="send">
        <fieldset>
          <legend>What is wrong?</legend>
          <label v-for="entry in reasons" :key="entry.id" class="check">
            <input v-model="reason" type="radio" name="report-reason" :value="entry.id" required />
            {{ entry.label }}
          </label>
        </fieldset>
        <label>
          Note (optional)
          <textarea v-model="note" rows="2" maxlength="500" />
        </label>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div class="user-actions">
          <button type="submit" class="primary" :disabled="busy || !reason">Send report</button>
          <button type="button" :disabled="busy" @click="open = false">Cancel</button>
        </div>
      </form>
    </ModalDialog>
  </div>
</template>
