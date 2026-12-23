<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, type ReviewCard, type TypedResult } from "../api/client";
import { isPhone } from "../layout";
import { learningLanguage } from "../settings";
import { t } from "../i18n";

/** Eingabe für die Lücke auf der Lernkarte. Je Karte neu anlegen (key). */
const props = defineProps<{
  card: ReviewCard;
  /** Man kann die Szene hören. Sonst steht die Bedeutung als Hinweis da, denn viele Wörter würden in den Satz passen. */
  audible: boolean;
}>();
const emit = defineEmits<{ checked: [result: TypedResult, typed: string]; replay: [] }>();

const input = ref<HTMLInputElement | null>(null);
const text = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const hint = ref(false);
const meanings = computed(() => (props.audible && !hint.value ? null : props.card.meanings.slice(0, 3).join(", ")));

// Auf dem Handy würde die Tastatur sofort die halbe Karte verdecken
const focus = () => input.value?.focus({ preventScroll: true });
onMounted(() => isPhone.value || focus());

async function check() {
  if (busy.value) return;
  const typed = text.value.trim();
  // Enter ohne Eingabe: noch einmal hören
  if (!typed) return emit("replay");
  busy.value = true;
  error.value = null;
  try {
    emit("checked", await api.checkTyped(props.card.progressId, typed, props.card.examples[0]), typed);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function showHint() {
  hint.value = true;
  if (!isPhone.value) focus();
}

defineExpose({ focus });
</script>

<template>
  <form class="typed-answer" @submit.prevent="check">
    <div class="typed-row">
      <input
        ref="input"
        v-model="text"
        type="text"
        maxlength="200"
        :lang="learningLanguage"
        :placeholder="learningLanguage === 'ja' ? t('Kanji, kana or romaji') : t('Type the missing word')"
        :aria-label="t('Missing word')"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="done"
      />
      <button type="submit" class="primary" :disabled="busy || !text.trim()">{{ t("Check") }} <kbd>{{ t("Enter") }}</kbd></button>
    </div>
    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="meanings" class="typed-hint">{{ meanings }}</p>
    <button v-else-if="meanings === null && card.meanings.length" type="button" class="play" @click="showHint">{{ t("Show meaning") }}</button>
  </form>
</template>
