import { ref } from "vue";

import { api, type LearningMode } from "./api/client";

/** Lernmodus des Nutzers, app-weit geteilt. */
export const learningMode = ref<LearningMode>("form");

export async function loadSettings() {
  learningMode.value = (await api.getSettings()).learningMode;
}

export async function saveLearningMode(mode: LearningMode) {
  learningMode.value = (await api.setLearningMode(mode)).learningMode;
}
