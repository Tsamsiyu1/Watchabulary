import type { LearningLanguage } from "../languages.js";
import type { TextAnalyzer } from "./analyzer.js";
import type { Dictionary } from "./japanese/dictionary.js";

/** Was zum Import von Text gebraucht wird, beides für dieselbe Sprache */
export interface LanguageTools {
  tokenizer: TextAnalyzer;
  /** null, solange keins installiert ist */
  dictionary: Dictionary | null;
}

/**
 * Für Importe. Fehlt das Wörterbuch der Sprache noch, wird es dabei geladen, und die Bedeutungen kommen danach. In
 * `action` wird importiert. Wörter, die das Wörterbuch nicht kennt, übersetzt danach DeepL, außer `onNewWords` kümmert
 * sich darum. Das bekommt die höchste ID vor dem Import.
 */
export type ImportWith = <T>(
  language: LearningLanguage,
  action: (tools: LanguageTools) => Promise<T>,
  onNewWords?: (after: number) => Promise<void>,
) => Promise<T>;

export type ToolsFor = (language: LearningLanguage) => Promise<LanguageTools>;
