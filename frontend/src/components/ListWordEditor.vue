<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type ListVocabularyItem } from "../api/client";
import { learningLanguage } from "../settings";
import { t } from "../i18n";

/** Lesung, Bedeutung und Notiz eines Wortes, nur für diese Liste. */
const props = defineProps<{ listId: number; item: ListVocabularyItem }>();
const emit = defineEmits<{ changed: [] }>();

const reading = ref("");
const meanings = ref("");
const note = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

/** Beim Lernen nach Formen stehen in meanings gebeugte Bedeutungen, die Liste gilt für die Grundform. */
const shown = (item: ListVocabularyItem) => (item.baseMeanings.length ? item.baseMeanings : item.meanings).join("\n");

watch(
  () => props.item,
  (item) => {
    reading.value = item.reading ?? "";
    meanings.value = shown(item);
    note.value = item.note;
    error.value = null;
  },
  { immediate: true },
);

/** Solange niemand die Bedeutungen ändert, bleiben die aus dem Wörterbuch. */
const changedMeanings = computed(() => props.item.ownMeanings || meanings.value !== shown(props.item));

const source = computed(() => {
  const from = props.item.source;
  if (!from) return null;
  return [from.title, from.season !== null ? t("Season {season}", { season: from.season }) : null, from.episode !== null ? t("Episode {number}", { number: from.episode }) : null].filter(Boolean).join(" · ");
});

async function run(action: () => Promise<void>) {
  error.value = null;
  busy.value = true;
  try {
    await action();
    emit("changed");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

const save = (own = changedMeanings.value) =>
  run(() =>
    api.updateListWord(props.listId, props.item.listWordId, {
      reading: reading.value.trim() || null,
      meanings: own ? meanings.value.split("\n") : [],
      note: note.value,
    }),
  );
const remove = () => run(() => api.removeListWord(props.listId, props.item.listWordId));
</script>

<template>
  <form class="list-word stack" @submit.prevent="save()">
    <h3>{{ t("In this list") }}</h3>
    <p v-if="source" class="muted">{{ t("From {source}", { source }) }}</p>
    <label v-if="learningLanguage === 'ja'">{{ t("Reading") }}<input v-model="reading" :lang="learningLanguage" maxlength="100" /></label>
    <label>
      {{ t("Meanings, one per line") }}
      <textarea v-model="meanings" rows="3" />
    </label>
    <label>
      {{ t("Note") }}
      <textarea v-model="note" rows="2" maxlength="2000" :placeholder="t('e.g. what it means in this scene')" />
    </label>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="actions">
      <button type="submit" :disabled="busy">{{ t("Save") }}</button>
      <button v-if="item.ownMeanings" type="button" :disabled="busy" @click="save(false)">{{ t("Use dictionary meanings") }}</button>
      <button type="button" class="danger" :disabled="busy" @click="remove">{{ t("Remove from list") }}</button>
    </div>
  </form>
</template>
