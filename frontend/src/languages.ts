import { t, type MessageKey } from "./i18n";

/** Sprachen, die man lernen kann, und die eigenen, in denen Bedeutungen und Übersetzungen stehen. */
export const learningLanguages = ["ja", "en"] as const;
export type LearningLanguage = (typeof learningLanguages)[number];
export const nativeLanguages = ["de", "en"] as const;
export type NativeLanguage = (typeof nativeLanguages)[number];

const languageNames: Record<LearningLanguage | NativeLanguage, MessageKey> = { ja: "Japanese", en: "English", de: "German" };
export const languageName = (language: LearningLanguage | NativeLanguage) => t(languageNames[language]);
/** Wie die Sprache sich selbst nennt, damit man die eigene auch ohne Englisch findet */
export const ownNames: Record<LearningLanguage | NativeLanguage, string> = { ja: "日本語", en: "English", de: "Deutsch" };

/** Seine eigene Sprache lernt man nicht. */
export const canLearn = (native: NativeLanguage, learning: LearningLanguage) => (native as string) !== learning;

const cefrLevels = ["C2", "C1", "B2", "B1", "A2", "A1"];

/** Einteilung der Wörter nach Schwierigkeit, der Server zählt von 1 (schwer) aufwärts */
export const levelTest = (language: LearningLanguage) => (language === "en" ? "CEFR" : "JLPT");
export const levelName = (language: LearningLanguage, level: number) => (language === "en" ? cefrLevels[level - 1] : `N${level}`);
/** Die leichteste zuerst */
export const levelsOf = (language: LearningLanguage) => (language === "en" ? [6, 5, 4, 3, 2, 1] : [5, 4, 3, 2, 1]);
