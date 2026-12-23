<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, type ExamTaskType } from "../api/client";
import { examTasks, saveExamTasks } from "../settings";
import { t, type MessageKey } from "../i18n";
import { canPlay } from "../videos";

/** Lernmethoden in Prüfung, Auffrischen und Runden mit neuen Wörtern, gespeichert gleich beim Anklicken */
const groups: { title: MessageKey | null; types: { id: ExamTaskType; label: MessageKey; description: MessageKey }[] }[] = [
  {
    title: null,
    types: [
      { id: "gap", label: "Fill the gap", description: "Type the missing word into the sentence" },
      { id: "choice", label: "Multiple choice", description: "Pick the meaning or the missing word out of four answers" },
    ],
  },
  {
    title: "Listening, sound only",
    types: [
      { id: "listenWord", label: "Words", description: "Hear the scene and type the missing word" },
      { id: "listenSentence", label: "Sentences", description: "Only hear the sentence and pick what it means out of four answers" },
    ],
  },
  {
    title: "Listening with video",
    types: [
      { id: "watchWord", label: "Words", description: "Watch the scene and type the missing word" },
      { id: "watchSentence", label: "Sentences", description: "Watch the scene without text and pick what the sentence means out of four answers" },
    ],
  },
];

/** DeepL ist eingerichtet, null, solange das nicht bekannt ist */
const canTranslate = ref<boolean | null>(null);
onMounted(async () => (canTranslate.value = (await api.features().catch(() => null))?.translation ?? null));
/** Warum gerade eine andere Aufgabe kommt */
const missing = computed(() => {
  if (!canPlay.value) return t("This device cannot play scenes right now, so you get other tasks instead of listening.");
  if (canTranslate.value === false) return t("Without DeepL, listening to sentences only works with sentences that are already translated.");
  return null;
});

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
    <h2>{{ t("Learning methods") }}</h2>
    <p class="muted">{{ t("Which tasks you want in exams, when brushing up and in rounds of new words. At least one stays on.") }}</p>
    <div v-for="{ title, types } in groups" :key="title ?? ''" class="stack exam-tasks" role="group" :aria-label="title ? t(title) : undefined">
      <h3 v-if="title">{{ t(title) }}</h3>
      <label v-for="type in types" :key="type.id" class="check">
        <input type="checkbox" :checked="examTasks.includes(type.id)" :disabled="busy || (examTasks.length === 1 && examTasks.includes(type.id))" @change="toggle(type.id, $event)" />
        <span>{{ t(type.label) }} <small class="muted">{{ t(type.description) }}</small></span>
      </label>
    </div>
    <p class="muted">{{ t("Listening needs a scene with sound. Where there is none, for example in books, you get a different task.") }} {{ missing }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>
