import { ref } from "vue";

import { api, type LearningMode, type NewCardOrder, type ReviewCounts } from "./api/client";
import { useTheme } from "./theme";

/** Lernmodus des Nutzers, app-weit geteilt. */
export const learningMode = ref<LearningMode>("form");
/** Neue Karten pro Tag im Vokabeltrainer */
export const newCardsPerDay = ref(20);
/** Reihenfolge neuer Karten */
export const newCardOrder = ref<NewCardOrder>("appearance");
/** Video über die ganze Breite der Lernkarte */
export const largePlayer = ref(false);
/** Was heute im Trainer ansteht (für die Kopfzeile) */
export const dueCounts = ref<ReviewCounts | null>(null);

export async function loadSettings() {
  const settings = await api.getSettings();
  learningMode.value = settings.learningMode;
  newCardsPerDay.value = settings.newCardsPerDay;
  newCardOrder.value = settings.newCardOrder;
  largePlayer.value = settings.largePlayer;
  useTheme(settings.theme, settings.themeColors);
  await refreshDueCounts();
}

export async function refreshDueCounts() {
  dueCounts.value = await api.reviewCounts();
}

export async function saveLearningMode(mode: LearningMode) {
  learningMode.value = (await api.saveSettings({ learningMode: mode })).learningMode;
  await refreshDueCounts();
}

export async function saveTrainerSettings(values: { newCardsPerDay: number; newCardOrder: NewCardOrder; largePlayer: boolean }) {
  const settings = await api.saveSettings(values);
  newCardsPerDay.value = settings.newCardsPerDay;
  newCardOrder.value = settings.newCardOrder;
  largePlayer.value = settings.largePlayer;
  await refreshDueCounts();
}
