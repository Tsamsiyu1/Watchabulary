<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { api, type ListDetails, type VocabularyListSummary } from "../api/client";
import ListForm from "../components/ListForm.vue";
import { languageNames } from "../languages";
import { learningLanguage, learningMode } from "../settings";

/** Eigene Vokabellisten: anlegen, öffnen und Dateien anderer importieren. */
const router = useRouter();
const lists = ref<VocabularyListSummary[]>([]);
const loading = ref(true);
const creating = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const imported = ref<{ id: number; text: string } | null>(null);

const words = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "word" : "words"}`;
const percent = (list: VocabularyListSummary, count: number) => (list.words ? (count / list.words) * 100 : 0);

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

const load = () =>
  run(async () => {
    lists.value = await api.lists();
    loading.value = false;
  });

const create = (details: ListDetails) =>
  run(async () => {
    const { id } = await api.createList(details);
    await router.push({ name: "list", params: { id } });
  });

function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Dieselbe Datei soll sich noch einmal wählen lassen
  input.value = "";
  if (!file) return;
  imported.value = null;
  run(async () => {
    let content: unknown;
    try {
      content = JSON.parse(await file.text());
    } catch {
      throw new Error("This file is not a Watchabulary list");
    }
    const { id, added, skipped } = await api.importList(content);
    lists.value = await api.lists();
    const name = lists.value.find((list) => list.id === id)?.name ?? file.name;
    imported.value = { id, text: `“${name}” imported with ${words(added)}${skipped ? `, ${skipped} skipped (duplicates or not ${languageNames[learningLanguage.value]})` : ""}.` };
  });
}

onMounted(load);
watch(learningMode, load);
</script>

<template>
  <div class="lists">
    <div class="episode-head">
      <div>
        <h1>Vocabulary lists</h1>
        <p class="muted">Collect words, for example for one anime, and pass the list on as a file.</p>
      </div>
      <div class="deck-actions">
        <label class="button" :class="{ disabled: busy }">
          Import list
          <input type="file" accept=".json,application/json" class="visually-hidden" :disabled="busy" @change="importFile" />
        </label>
        <button type="button" :disabled="creating" @click="creating = true">New list</button>
      </div>
    </div>

    <ListForm v-if="creating" submit-label="Create list" :busy="busy" @save="create" @cancel="creating = false" />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="imported" class="success" role="status">
      {{ imported.text }} <RouterLink :to="{ name: 'list', params: { id: imported.id } }">Open list</RouterLink>
    </p>

    <p v-if="loading && !error" class="muted">Loading …</p>
    <div v-else-if="!lists.length && !creating && !loading" class="card empty">
      <p>No lists yet.</p>
      <p class="muted">Create one here, or press “+ Add to list” on the words of an episode. If someone sent you a list, import the file.</p>
    </div>
    <ul v-else class="list-cards">
      <li v-for="list in lists" :key="list.id">
        <RouterLink :to="{ name: 'list', params: { id: list.id } }" class="card list-card">
          <strong>{{ list.name }}</strong>
          <span class="muted">{{ words(list.words) }}<template v-if="list.author"> · by {{ list.author }}</template></span>
          <span v-if="list.description" class="list-description">{{ list.description }}</span>
          <div class="jlpt-bar" :title="`${list.learned} learned · ${list.learning} currently learning · ${list.planned} in progress`">
            <div class="segment learned" :style="{ width: `${percent(list, list.learned)}%` }" />
            <div class="segment learning" :style="{ width: `${percent(list, list.learning)}%` }" />
            <div class="segment planned" :style="{ width: `${percent(list, list.planned)}%` }" />
          </div>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
