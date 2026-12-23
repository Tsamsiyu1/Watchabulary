<script setup lang="ts">
import { nextTick, ref } from "vue";

import { api, type ReviewExample } from "../api/client";

/** Auf der Lernkarte: dem Admin melden, dass mit dem Wort etwas nicht stimmt. */
const props = defineProps<{ progressId: number; example?: ReviewExample }>();

const open = ref(false);
const sent = ref(false);
const busy = ref(false);
const note = ref("");
const error = ref<string | null>(null);
const field = ref<HTMLTextAreaElement | null>(null);

function show() {
  open.value = true;
  nextTick(() => field.value?.focus());
}

async function send() {
  busy.value = true;
  error.value = null;
  try {
    await api.reportWord(props.progressId, note.value.trim(), props.example);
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
  <!-- Tasten gelten hier dem Textfeld, nicht der Karte -->
  <div class="report-word" @keydown.stop>
    <p v-if="sent" class="muted" role="status">Reported. An admin will take a look.</p>
    <button v-else-if="!open" type="button" class="text-link" @click="show">Something wrong with this word?</button>
    <form v-else class="stack" @submit.prevent="send" @keydown.esc="open = false">
      <label>
        What is wrong? (optional)
        <textarea ref="field" v-model="note" rows="2" maxlength="500" placeholder="e.g. part of the word is missing" />
      </label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="user-actions">
        <button type="submit" class="primary" :disabled="busy">Report to admin</button>
        <button type="button" :disabled="busy" @click="open = false">Cancel</button>
      </div>
    </form>
  </div>
</template>
