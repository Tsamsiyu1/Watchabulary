<script setup lang="ts">
import { ref, watch } from "vue";

import { levelTest } from "../languages";
import { largePlayer, learningLanguage, newCardOrder, newCardsPerDay, newWordRounds, saveTrainerSettings } from "../settings";
import { t } from "../i18n";

/** Neue Wörter pro Tag, ihre Reihenfolge und wie sie gelernt werden */
defineProps<{ /** Bei der Einrichtung: Gespeichert wird mit dem Knopf darunter (form="trainer-settings") */ setup?: boolean }>();
const emit = defineEmits<{ saved: [] }>();

const error = ref<string | null>(null);
const busy = ref(false);

const newPerDay = ref(newCardsPerDay.value);
watch(newCardsPerDay, (value) => (newPerDay.value = value));
const order = ref(newCardOrder.value);
watch(newCardOrder, (value) => (order.value = value));
const rounds = ref(newWordRounds.value);
watch(newWordRounds, (value) => (rounds.value = value));
const large = ref(largePlayer.value);
watch(largePlayer, (value) => (large.value = value));

async function save() {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await saveTrainerSettings({ newCardsPerDay: Number(newPerDay.value), newCardOrder: order.value, newWordRounds: rounds.value, largePlayer: large.value });
    emit("saved");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card">
    <h2>{{ t("Vocabulary trainer") }}</h2>
    <p class="muted">{{ t("How many new words are added per day. Due reviews are always shown.") }}</p>
    <form id="trainer-settings" class="stack" @submit.prevent="save">
      <label>
        {{ t("New cards per day") }}
        <input v-model.number="newPerDay" type="number" min="0" max="500" required />
      </label>
      <label>
        {{ t("Order of new words") }}
        <select v-model="order">
          <option value="appearance">{{ t("First appearance, as in the series or book") }}</option>
          <option value="easy">{{ t("Easy words first, by {levelTest} level", { levelTest: levelTest(learningLanguage) }) }}</option>
          <option value="common">{{ t("Most common words first") }}</option>
        </select>
      </label>
      <label>
        {{ t("How you learn new words") }}
        <select v-model="rounds">
          <option :value="true">{{ t("In small rounds of 2 or 3 words") }}</option>
          <option :value="false">{{ t("One card at a time, as in Anki") }}</option>
        </select>
        <small v-if="rounds" class="muted">
          {{
            setup
              ? t("You see each new word, then practise it with the learning methods you choose in the next step, mixed with the others. After that it is reviewed as usual.")
              : t("You see each new word, then practise it with the learning methods you have switched on below, mixed with the others. After that it is reviewed as usual.")
          }}
        </small>
      </label>
      <label>
        {{ t("Video on the card") }}
        <select v-model="large">
          <option :value="false">{{ t("Small") }}</option>
          <option :value="true">{{ t("Large, across the whole card") }}</option>
        </select>
      </label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button v-if="!setup" type="submit" :disabled="busy">{{ t("Save") }}</button>
    </form>
  </section>
</template>
