<script setup lang="ts">
import { computed, ref } from "vue";

import { api, type LearningMode, type VocabularyListSummary } from "../api/client";
import { t } from "../i18n";

/** Nimmt Wörter in eine eigene Vokabelliste auf, auf Wunsch in eine neue. */
const props = defineProps<{
  kind: LearningMode;
  ids: number[];
  /** Folge, aus der die Wörter stammen */
  unitId?: number;
  label: string;
}>();

const open = ref(false);
const lists = ref<VocabularyListSummary[]>([]);
const target = ref<number | "new">("new");
const name = ref("");
const busy = ref(false);
const error = ref<string | null>(null);
const done = ref<{ id: number; text: string } | null>(null);
const ready = computed(() => !busy.value && (target.value !== "new" || name.value.trim() !== ""));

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

const show = () =>
  run(async () => {
    done.value = null;
    lists.value = await api.lists();
    target.value = lists.value[0]?.id ?? "new";
    open.value = true;
  });

const add = () =>
  run(async () => {
    if (target.value === "new") {
      const created = name.value.trim();
      const { id } = await api.createList({ name: created });
      // Schlägt das Aufnehmen fehl, geht der nächste Versuch in dieselbe Liste
      lists.value = await api.lists();
      target.value = id;
      name.value = "";
    }
    const id = target.value;
    const { added, skipped } = await api.addToList(id, { kind: props.kind, ids: props.ids, mediaUnitId: props.unitId });
    const title = lists.value.find((list) => list.id === id)?.name ?? t("the list");
    done.value = {
      id,
      text: added === 0 ? t("Already in “{title}”", { title }) : [t("{n} word added to “{title}”|{n} words added to “{title}”", { n: added, title }), skipped && t("{skipped} already there", { skipped })].filter(Boolean).join(", "),
    };
    open.value = false;
  });
</script>

<template>
  <div class="add-to-list">
    <button v-if="!open" type="button" class="button small" :disabled="busy" @click="show">{{ label }}</button>
    <form v-else @submit.prevent="ready && add()">
      <select v-model="target" :aria-label="t('List')">
        <option v-for="list in lists" :key="list.id" :value="list.id">{{ list.name }}</option>
        <option value="new">{{ t("New list …") }}</option>
      </select>
      <input v-if="target === 'new'" v-model="name" maxlength="100" :placeholder="t('Name of the list')" :aria-label="t('Name of the new list')" />
      <button type="submit" :disabled="!ready">{{ ids.length > 1 ? t("Add {n}", { n: ids.length }) : t("Add") }}</button>
      <button type="button" class="link" @click="open = false">{{ t("Cancel") }}</button>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="done" class="muted" role="status">
      {{ done.text }} · <RouterLink :to="{ name: 'list', params: { id: done.id } }">{{ t("Open") }}</RouterLink>
    </p>
  </div>
</template>
