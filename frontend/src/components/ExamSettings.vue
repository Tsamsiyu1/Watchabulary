<script setup lang="ts">
import { ref } from "vue";

import type { ExamTaskType } from "../api/client";
import { examTasks, saveExamTasks } from "../settings";
import { t, type MessageKey } from "../i18n";

/** Aufgabenarten der Prüfung, gespeichert gleich beim Anklicken */
const types: { id: ExamTaskType; label: MessageKey; description: MessageKey }[] = [
  { id: "gap", label: "Fill the gap", description: "Type the missing word into the sentence" },
  { id: "choice", label: "Multiple choice", description: "Pick the meaning or the missing word out of four answers" },
];

const busy = ref(false);
const error = ref<string | null>(null);

async function toggle(id: ExamTaskType, event: Event) {
  const box = event.target as HTMLInputElement;
  busy.value = true;
  error.value = null;
  try {
    await saveExamTasks(box.checked ? [...examTasks.value, id] : examTasks.value.filter((type) => type !== id));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    box.checked = examTasks.value.includes(id);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card">
    <h2>{{ t("Exam and brushing up") }}</h2>
    <p class="muted">{{ t("Which tasks you want in an exam and when brushing up. At least one stays selected.") }}</p>
    <div class="stack exam-tasks">
      <label v-for="type in types" :key="type.id" class="check">
        <input type="checkbox" :checked="examTasks.includes(type.id)" :disabled="busy || (examTasks.length === 1 && examTasks.includes(type.id))" @change="toggle(type.id, $event)" />
        <span>{{ t(type.label) }} <small class="muted">{{ t(type.description) }}</small></span>
      </label>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>
