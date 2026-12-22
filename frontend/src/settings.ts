import { ref } from "vue";

import { api, type LearningMode, type ReviewCounts } from "./api/client";

/** Lernmodus des Nutzers, app-weit geteilt. */
export const learningMode = ref<LearningMode>("form");
/** Neue Karten pro Tag im Vokabeltrainer */
export const newCardsPerDay = ref(20);
/** Einfache Wörter (N5) zuerst statt in der Reihenfolge der Serie */
export const easyFirst = ref(false);
/** Was heute im Trainer ansteht (für die Kopfzeile) */
export const dueCounts = ref<ReviewCounts | null>(null);

export async function loadSettings() {
  const settings = await api.getSettings();
  learningMode.value = settings.learningMode;
  newCardsPerDay.value = settings.newCardsPerDay;
  easyFirst.value = settings.easyFirst;
  await refreshDueCounts();
}

export async function refreshDueCounts() {
  dueCounts.value = await api.reviewCounts();
}

export async function saveLearningMode(mode: LearningMode) {
  learningMode.value = (await api.saveSettings({ learningMode: mode })).learningMode;
  await refreshDueCounts();
}

export async function saveEasyFirst(value: boolean) {
  easyFirst.value = (await api.saveSettings({ easyFirst: value })).easyFirst;
}

export async function saveNewCardsPerDay(value: number) {
  newCardsPerDay.value = (await api.saveSettings({ newCardsPerDay: value })).newCardsPerDay;
  await refreshDueCounts();
}
