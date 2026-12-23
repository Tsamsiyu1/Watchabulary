<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { api, listExportUrl, type ListDetails, type ListVocabularyItem, type VocabularyListSummary } from "../api/client";
import ListForm from "../components/ListForm.vue";
import ListWordEditor from "../components/ListWordEditor.vue";
import VocabularyList from "../components/VocabularyList.vue";
import { learningLanguage, learningMode, refreshDueCounts } from "../settings";
import { formatPercent, t } from "../i18n";

/** Eine eigene Vokabelliste: Wörter ergänzen und bearbeiten, lernen, als Datei weitergeben. */
const props = defineProps<{ id: number }>();
const router = useRouter();

const list = ref<VocabularyListSummary | null>(null);
const items = ref<ListVocabularyItem[]>([]);
const loading = ref(true);
const busy = ref(false);
const editing = ref(false);
/** Löschen braucht einen zweiten Klick */
const confirming = ref(false);
const error = ref<string | null>(null);
const typed = reactive({ word: "", meaning: "", note: "" });

const percent = computed(() => (count: number) => (list.value?.words ? (count / list.value.words) * 100 : 0));
const learnable = computed(() => items.value.some((item) => item.meanings.length));

async function run(action: () => Promise<void>) {
  error.value = null;
  busy.value = true;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function load() {
  const { id } = props;
  const { items: words, mode: _mode, ...details } = await api.getList(id);
  // Inzwischen eine andere Liste geöffnet
  if (id !== props.id) return;
  list.value = details;
  items.value = words;
}

/** Lernstand geändert: nur die Zahlen, die Wörter kennt die Liste schon */
async function refresh() {
  const [all] = await Promise.all([api.lists(), refreshDueCounts()]);
  list.value = all.find((entry) => entry.id === props.id) ?? list.value;
}

const saveDetails = (details: ListDetails) =>
  run(async () => {
    await api.updateList(props.id, details);
    editing.value = false;
    await load();
  });

const addWord = () =>
  run(async () => {
    const meanings = typed.meaning.split(/[;；]/).map((m) => m.trim()).filter(Boolean);
    await api.addListWord(props.id, { word: typed.word, meanings, note: typed.note });
    Object.assign(typed, { word: "", meaning: "", note: "" });
    await load();
  });

const remove = () =>
  run(async () => {
    await api.deleteList(props.id);
    await refreshDueCounts();
    await router.push({ name: "lists" });
  });

watch(
  () => [props.id, learningMode.value],
  async () => {
    loading.value = true;
    await run(load);
    loading.value = false;
  },
  { immediate: true },
);
</script>

<template>
  <div class="episode">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <RouterLink v-if="!list" to="/lists" class="muted back">← {{ t("Lists") }}</RouterLink>
    <template v-else>
      <div class="episode-head">
        <div>
          <RouterLink to="/lists" class="muted back">← {{ t("Lists") }}</RouterLink>
          <h1>{{ list.name }}</h1>
          <p v-if="list.author" class="muted">{{ t("by {author}", { author: list.author }) }}</p>
          <p v-if="list.description" class="list-description">{{ list.description }}</p>
        </div>
        <div class="stat">
          <strong>{{ formatPercent(Math.round(percent(list.learned))) }}</strong>
          <span class="muted">{{ t("{learned} of {words} learned", { learned: list.learned, words: list.words }) }}</span>
          <div class="jlpt-bar" :title="t('{learned} learned · {learning} currently learning · {planned} in progress', { learned: list.learned, learning: list.learning, planned: list.planned })">
            <div class="segment learned" :style="{ width: `${percent(list.learned)}%` }" />
            <div class="segment learning" :style="{ width: `${percent(list.learning)}%` }" />
            <div class="segment planned" :style="{ width: `${percent(list.planned)}%` }" />
          </div>
        </div>
      </div>

      <ListForm v-if="editing" :initial="list" :submit-label="t('Save')" :busy="busy" @save="saveDetails" @cancel="editing = false" />
      <div v-else class="deck-bar card">
        <div class="deck-actions">
          <button type="button" @click="editing = true">{{ t("Edit") }}</button>
          <a :href="listExportUrl(id)" download class="button" :title="t('Download the list as a file that others can import')">{{ t("Export") }}</a>
          <button v-if="!confirming" type="button" class="danger" @click="confirming = true">{{ t("Delete") }}</button>
          <template v-else>
            <button type="button" class="danger" :disabled="busy" @click="remove">{{ t("Delete this list for good") }}</button>
            <button type="button" class="link" @click="confirming = false">{{ t("Cancel") }}</button>
          </template>
        </div>
        <div class="deck-actions">
          <RouterLink v-if="list.learned + list.learning" :to="{ name: 'brush-up', query: { list: id } }" class="button">{{ t("Brush up") }}</RouterLink>
          <RouterLink :to="{ name: 'review', query: { list: id } }" class="button primary" :class="{ disabled: !learnable }">{{ t("Learn this list") }}</RouterLink>
        </div>
      </div>
      <p v-if="confirming" class="muted">{{ t("Your learning progress stays. Only words whose meaning is written in this list can no longer be reviewed.") }}</p>

      <form class="card add-word" @submit.prevent="addWord">
        <label>{{ t("Word") }}<input v-model="typed.word" :lang="learningLanguage" required maxlength="100" :placeholder="learningLanguage === 'ja' ? '影分身の術' : 'wizard'" /></label>
        <label>{{ t("Meaning (optional)") }}<input v-model="typed.meaning" maxlength="500" :placeholder="t('empty = from the dictionary')" /></label>
        <label>{{ t("Note (optional)") }}<input v-model="typed.note" maxlength="2000" /></label>
        <button type="submit" :disabled="busy || !typed.word.trim()">{{ t("Add word") }}</button>
      </form>

      <VocabularyList :key="id" :items="items" :loading="loading" filter="all" @changed="refresh">
        <template #word="{ item }">
          <ListWordEditor :list-id="id" :item="item" @changed="load" />
        </template>
      </VocabularyList>
    </template>
  </div>
</template>
