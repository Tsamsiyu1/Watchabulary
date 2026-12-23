import type { LearningLanguage } from "../../languages.js";

const OLD_ENCODINGS: Record<LearningLanguage, string> = { ja: "shift_jis", en: "windows-1252" };

/**
 * Untertiteldatei als Text lesen. Dateien aus dem Netz sind nicht immer UTF-8,
 * sondern auch UTF-16 (mit BOM) oder in der früher üblichen Kodierung ihrer Sprache.
 */
export function decodeSubtitleFile(bytes: Uint8Array, language: LearningLanguage): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(OLD_ENCODINGS[language]).decode(bytes);
  }
}
