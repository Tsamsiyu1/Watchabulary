import { ref } from "vue";

import { api, type LearningMode, type NewCardOrder, type ReviewCounts, type Settings } from "./api/client";
import type { LearningLanguage, NativeLanguage } from "./languages";
import { useTheme } from "./theme";

/** Eigene Sprache: Bedeutungen und Übersetzungen */
export const nativeLanguage = ref<NativeLanguage>("en");
/** Was gelernt wird. Nur Medien und Wörter dieser Sprache sind zu sehen. */
export const learningLanguage = ref<LearningLanguage>("ja");
/** false: Der Nutzer muss die Sprachen erst noch wählen */
export const languagesChosen = ref(true);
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

function useLanguages(settings: Settings) {
  nativeLanguage.value = settings.nativeLanguage ?? "en";
  learningLanguage.value = settings.learningLanguage ?? "ja";
  languagesChosen.value = settings.nativeLanguage !== null && settings.learningLanguage !== null;
}

let loaded: { userId: number; done: Promise<void> } | null = null;

/** Einstellungen des angemeldeten Nutzers, einmal je Anmeldung geladen */
export function settingsOf(userId: number): Promise<void> {
  if (loaded?.userId !== userId) {
    const entry = { userId, done: loadSettings() };
    loaded = entry;
    entry.done.catch(() => {
      if (loaded === entry) loaded = null;
    });
  }
  return loaded!.done;
}

/** Nach dem Abmelden, sonst sähe ein zweites Konto noch die Einstellungen des ersten */
export function forgetSettings() {
  loaded = null;
}

export async function loadSettings() {
  const settings = await api.getSettings();
  useLanguages(settings);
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

export async function saveLanguages(values: { nativeLanguage: NativeLanguage; learningLanguage: LearningLanguage }) {
  useLanguages(await api.saveSettings(values));
  await refreshDueCounts();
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
