import { computed, ref } from "vue";

import { api, type ExamTaskType, type LearningMode, type NewCardOrder, type ReviewCounts, type Settings } from "./api/client";
import { canLearn, learningLanguages, type LearningLanguage, type NativeLanguage } from "./languages";
import { browserLanguage, setUiLanguage } from "./i18n";
import { useTheme } from "./theme";

/** Eigene Sprache: Bedeutungen und Übersetzungen */
export const nativeLanguage = ref<NativeLanguage>("en");
/** Was gelernt wird. Nur Medien und Wörter dieser Sprache sind zu sehen. */
export const learningLanguage = ref<LearningLanguage>("ja");
/** Lernsprachen, die der Admin freigegeben hat */
export const activeLanguages = ref<readonly LearningLanguage[]>(learningLanguages);
/** Davon die, in denen es schon etwas zu lernen gibt. Nur sie stehen zur Auswahl. */
export const availableLanguages = ref<readonly LearningLanguage[]>([]);
/** Die eigene Sprache ist gewählt */
export const nativeChosen = ref(true);
/** Es gibt eine Lernsprache. Ein neuer Server ohne Medien hat noch keine zur Auswahl. */
export const hasLearningLanguage = ref(true);
/** false: Der Nutzer muss die Sprachen erst noch wählen */
export const languagesChosen = ref(true);
/** false: Einstellungen und Tutorial nach der ersten Anmeldung stehen noch aus */
export const setupDone = ref(true);
/** Alles eingerichtet, die App ist nutzbar */
export const accountReady = computed(() => languagesChosen.value && setupDone.value);
/** Lernmodus des Nutzers, app-weit geteilt. */
export const learningMode = ref<LearningMode>("form");
/** Neue Karten pro Tag im Vokabeltrainer */
export const newCardsPerDay = ref(20);
/** Reihenfolge neuer Karten */
export const newCardOrder = ref<NewCardOrder>("appearance");
/** Video über die ganze Breite der Lernkarte */
export const largePlayer = ref(false);
/** Fortschrittsbalken zeigen, wo in der Folge die gelernten Wörter liegen */
export const progressPositions = ref(true);
/** Lernmethoden in Prüfung, Auffrischen und Runden mit neuen Wörtern */
export const examTasks = ref<ExamTaskType[]>(["gap", "choice", "listenWord", "listenSentence", "watchWord", "watchSentence"]);
/** Neue Wörter in Runden mit wechselnden Aufgaben lernen */
export const newWordRounds = ref(true);
/** Was heute im Trainer ansteht (für die Kopfzeile) */
export const dueCounts = ref<ReviewCounts | null>(null);

/** Was jemand mit dieser eigenen Sprache hier lernen kann */
export const choicesFor = (native: NativeLanguage) => availableLanguages.value.filter((language) => canLearn(native, language));

async function useLanguages(settings: Settings) {
  // Zuerst, damit nichts kurz in der falschen Sprache erscheint. Wer noch nicht gewählt hat, sieht die des Browsers.
  await setUiLanguage(settings.nativeLanguage ?? browserLanguage());
  nativeLanguage.value = settings.nativeLanguage ?? "en";
  learningLanguage.value = settings.learningLanguage ?? "ja";
  activeLanguages.value = settings.activeLanguages;
  availableLanguages.value = settings.availableLanguages;
  const { nativeLanguage: native, learningLanguage: learning } = settings;
  nativeChosen.value = native !== null;
  hasLearningLanguage.value = learning !== null && settings.availableLanguages.includes(learning);
  // Ohne Auswahl gibt es nichts zu fragen, das kommt nach dem ersten Import
  languagesChosen.value = native !== null && (hasLearningLanguage.value || !choicesFor(native).length);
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
  void setUiLanguage(browserLanguage());
}

export async function loadSettings() {
  const settings = await api.getSettings();
  await useLanguages(settings);
  setupDone.value = settings.setupDone;
  learningMode.value = settings.learningMode;
  newCardsPerDay.value = settings.newCardsPerDay;
  newCardOrder.value = settings.newCardOrder;
  largePlayer.value = settings.largePlayer;
  progressPositions.value = settings.progressPositions;
  examTasks.value = settings.examTasks;
  newWordRounds.value = settings.newWordRounds;
  useTheme(settings.theme, settings.themeColors);
  await refreshDueCounts();
}

export async function refreshDueCounts() {
  dueCounts.value = await api.reviewCounts();
}

/** Womit die Server-Einstellungen beginnen: die eigene Lernsprache, wenn sie aktiv ist */
export const adminLanguage = () => activeLanguages.value.find((language) => language === learningLanguage.value) ?? activeLanguages.value[0];

/** Nach einem Import oder einer Änderung des Admins kann es andere Sprachen zur Auswahl geben */
export async function refreshLanguages() {
  await useLanguages(await api.getSettings());
}

/** learningLanguage null: Es gibt noch nichts zu lernen */
export async function saveLanguages(values: { nativeLanguage: NativeLanguage; learningLanguage: LearningLanguage | null }) {
  await useLanguages(await api.saveSettings(values));
  await refreshDueCounts();
}

export async function saveLearningMode(mode: LearningMode) {
  learningMode.value = (await api.saveSettings({ learningMode: mode })).learningMode;
  await refreshDueCounts();
}

export async function saveProgressPositions(value: boolean) {
  progressPositions.value = (await api.saveSettings({ progressPositions: value })).progressPositions;
}

export async function finishSetup() {
  setupDone.value = (await api.saveSettings({ setupDone: true })).setupDone;
}

export async function saveExamTasks(value: ExamTaskType[]) {
  examTasks.value = (await api.saveSettings({ examTasks: value })).examTasks;
}

export async function saveTrainerSettings(values: { newCardsPerDay: number; newCardOrder: NewCardOrder; newWordRounds: boolean; largePlayer: boolean }) {
  const settings = await api.saveSettings(values);
  newCardsPerDay.value = settings.newCardsPerDay;
  newCardOrder.value = settings.newCardOrder;
  newWordRounds.value = settings.newWordRounds;
  largePlayer.value = settings.largePlayer;
  await refreshDueCounts();
}
