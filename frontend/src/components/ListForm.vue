<script setup lang="ts">
import { reactive } from "vue";

import type { ListDetails } from "../api/client";
import { t } from "../i18n";

/** Name, Beschreibung und Ersteller einer Vokabelliste. */
const props = defineProps<{ initial?: ListDetails; submitLabel: string; busy: boolean }>();
const emit = defineEmits<{ save: [ListDetails]; cancel: [] }>();
const form = reactive<ListDetails>({
  name: props.initial?.name ?? "",
  description: props.initial?.description ?? "",
  author: props.initial?.author ?? "",
});
</script>

<template>
  <form class="card stack list-form" @submit.prevent="emit('save', { ...form })">
    <label>{{ t("Name") }}<input v-model="form.name" required maxlength="100" :placeholder="t('e.g. Naruto, season 1')" /></label>
    <label>
      {{ t("Description") }}
      <textarea v-model="form.description" rows="2" maxlength="2000" />
    </label>
    <label>{{ t("Created by (optional, visible to everyone you give the list to)") }}<input v-model="form.author" maxlength="100" /></label>
    <div class="actions">
      <button type="submit" :disabled="busy || !form.name.trim()">{{ submitLabel }}</button>
      <button type="button" class="link" @click="emit('cancel')">{{ t("Cancel") }}</button>
    </div>
  </form>
</template>
