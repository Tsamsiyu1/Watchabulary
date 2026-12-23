/** Sprachen, die man lernen kann. Medien, Grundformen und Vokabellisten gehören zu genau einer davon. */
export const learningLanguages = ["ja", "en"] as const;
export type LearningLanguage = (typeof learningLanguages)[number];

/** Eigene Sprache: In ihr stehen Bedeutungen und übersetzte Sätze. */
export const nativeLanguages = ["de", "en"] as const;
export type NativeLanguage = (typeof nativeLanguages)[number];

/** Gilt für alles aus der Zeit, als es nur Japanisch mit englischen Bedeutungen gab. */
export const DEFAULT_LEARNING_LANGUAGE: LearningLanguage = "ja";
export const DEFAULT_NATIVE_LANGUAGE: NativeLanguage = "en";

export const LANGUAGE_NAMES: Record<LearningLanguage | NativeLanguage, string> = { ja: "Japanese", en: "English", de: "German" };

/** Sprachcodes der Bedeutungen (lemma_meanings.language), wie JMdict sie schreibt */
export const MEANING_LANGUAGES: Record<NativeLanguage, string> = { de: "ger", en: "eng" };

/** Seine eigene Sprache lernt man nicht. */
export const canLearn = (native: NativeLanguage, learning: LearningLanguage): boolean => (native as string) !== learning;

/**
 * Sprache, in der Wörter einer Lernsprache übersetzt werden. Admins verwalten auch Wörter in ihrer eigenen Sprache,
 * dann ist es eine andere: Englische Wörter bekommen keine englische Übersetzung.
 */
export const translationLanguage = (native: NativeLanguage, learning: LearningLanguage): NativeLanguage =>
  canLearn(native, learning) ? native : nativeLanguages.find((language) => canLearn(language, learning))!;

/** null, wenn es die Sprache nicht gibt */
export const toLearningLanguage = (value: unknown): LearningLanguage | null =>
  learningLanguages.find((language) => language === value) ?? null;

/**
 * Bedeutungen in der eigenen Sprache. Kennt das Wörterbuch dort keine, dann die englischen und sonst irgendwelche, denn
 * ein Wort ganz ohne Bedeutung lässt sich nicht lernen.
 */
export function pickMeanings(all: readonly { language: string; meaning: string }[], native: NativeLanguage): string[] {
  for (const language of [MEANING_LANGUAGES[native], MEANING_LANGUAGES.en, all[0]?.language]) {
    const found = all.filter((row) => row.language === language);
    if (found.length > 0) return found.map((row) => row.meaning);
  }
  return [];
}
