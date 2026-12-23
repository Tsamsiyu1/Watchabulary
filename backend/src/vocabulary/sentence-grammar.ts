import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { subtitles } from "../db/schema.js";
import type { LearningLanguage, NativeLanguage } from "../languages.js";
import { PATTERNS, type PatternId } from "../lib/japanese/pattern-texts.js";
import { findPatterns } from "../lib/japanese/patterns.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";

/** Ein Satzmuster im Satz der Lernkarte, erklärt in der eigenen Sprache */
export interface SentencePattern {
  id: PatternId;
  /** Name des Musters, z. B. 〜てしまう */
  label: string;
  /** Wie es im Satz steht, z. B. 忘れちゃった */
  text: string;
  meaning: string;
  explanation: string;
}

/** Muster einer Untertitelzeile in der Reihenfolge des Satzes. Bisher gibt es sie nur für Japanisch. */
export async function getSentenceGrammar(
  db: Db,
  tokenizer: Tokenizer,
  subtitleId: number,
  learning: LearningLanguage,
  native: NativeLanguage,
): Promise<SentencePattern[]> {
  if (learning !== "ja") return [];
  const line = await db.select({ text: subtitles.text }).from(subtitles).where(eq(subtitles.id, subtitleId)).get();
  if (!line) return [];
  return findPatterns(tokenizer.tokenize(line.text).units, tokenizer.analyze(line.text)).map(({ id, start, end }) => ({
    id,
    label: PATTERNS[id].label,
    text: line.text.slice(start, end),
    ...PATTERNS[id][native],
  }));
}
