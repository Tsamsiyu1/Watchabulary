import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmas, wordCorrections } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import type { TextAnalyzer, TextUnit } from "../lib/analyzer.js";

/** Der Teil einer Korrektur ohne Datenbank: wird beim Import und beim Korrigieren von Hand gebraucht. */
export interface Span {
  start: number;
  end: number;
}

export type CorrectedWord = Pick<TextUnit, "baseForm" | "pos" | "reading" | "dictionaryForm">;

/** Grammatik einer Form, sofern die Textanalyse sie als ein Wort mit dieser Grundform erkennt */
export function grammarOf(tokenizer: TextAnalyzer, surface: string, baseForm: string): string[] {
  const { units } = tokenizer.tokenize(surface);
  return units.length === 1 && units[0].surface === surface && units[0].baseForm === baseForm ? units[0].grammar : [];
}

/**
 * Setzt an die Stelle von `wrong` ein Wort von `span.start` bis `span.end`. Wörter, die es überdeckt, fallen weg.
 * Was von ihnen übrig bleibt, wird neu zerlegt.
 */
export function replaceWord<T extends Span>(
  tokenizer: TextAnalyzer,
  text: string,
  units: T[],
  wrong: T,
  span: Span,
): { replaced: T[]; rest: TextUnit[] } {
  const replaced = units.filter((unit) => unit === wrong || (unit.start < span.end && unit.end > span.start));
  const fragments = [
    { start: Math.min(...replaced.map((unit) => unit.start)), end: span.start },
    { start: span.end, end: Math.max(...replaced.map((unit) => unit.end)) },
  ];
  const rest = fragments
    .filter(({ start, end }) => start < end)
    .flatMap(({ start, end }) =>
      tokenizer.tokenize(text.slice(start, end)).units.map((unit) => ({ ...unit, start: unit.start + start, end: unit.end + start })),
    );
  return { replaced, rest };
}

export interface CorrectionRule {
  before: number;
  after: number;
  surface: string;
  to: CorrectedWord;
}
/** Gemerkte Korrekturen nach Wortart und Grundform des falschen Worts */
export type CorrectionRules = Map<string, CorrectionRule[]>;

const ruleKey = ({ baseForm, pos }: { baseForm: string; pos: string }) => `${pos}\u0000${baseForm}`;

export async function loadCorrections(db: Db, language: LearningLanguage): Promise<CorrectionRules> {
  const words = new Map(
    (
      await db
        .select({ id: lemmas.id, baseForm: lemmas.baseForm, pos: lemmas.pos, reading: lemmas.reading, dictionaryForm: lemmas.dictionaryForm })
        .from(lemmas)
        .innerJoin(wordCorrections, eq(wordCorrections.toLemmaId, lemmas.id))
        .where(eq(lemmas.language, language))
        .all()
    ).map(({ id, ...word }) => [id, word]),
  );
  const rows = await db
    .select({
      baseForm: lemmas.baseForm,
      pos: lemmas.pos,
      toLemmaId: wordCorrections.toLemmaId,
      before: wordCorrections.before,
      after: wordCorrections.after,
      surface: wordCorrections.surface,
    })
    .from(wordCorrections)
    .innerJoin(lemmas, eq(wordCorrections.fromLemmaId, lemmas.id))
    .where(eq(lemmas.language, language))
    .all();

  const rules: CorrectionRules = new Map();
  // Die genaueste zuerst: Eine für jede Form gilt nur, wenn keine andere passt
  for (const { baseForm, pos, toLemmaId, ...rule } of rows.sort((a, b) => b.surface.length - a.surface.length)) {
    const key = ruleKey({ baseForm, pos });
    rules.set(key, [...(rules.get(key) ?? []), { ...rule, to: words.get(toLemmaId)! }]);
  }
  return rules;
}

/** Wendet gemerkte Korrekturen auf die Wörter einer Zeile an. */
export function applyCorrections(tokenizer: TextAnalyzer, text: string, units: TextUnit[], rules: CorrectionRules): TextUnit[] {
  if (!rules.size) return units;
  let current = units;
  // Auf eine Korrektur kann eine weitere folgen. Die Grenze schützt vor Korrekturen, die sich im Kreis drehen.
  for (let round = 0; round < units.length * 2 + 5; round++) {
    let changed = false;
    for (const unit of current) {
      const rule = rules.get(ruleKey(unit))?.find(({ before, after, surface }) => !surface || (unit.start >= before && text.slice(unit.start - before, unit.end + after) === surface));
      if (!rule) continue;
      const span = { start: unit.start - rule.before, end: unit.end + rule.after };
      const surface = text.slice(span.start, span.end);
      const { replaced, rest } = replaceWord(tokenizer, text, current, unit, span);
      const same = surface === unit.surface;
      const word: TextUnit = { ...rule.to, surface, grammar: same ? unit.grammar : grammarOf(tokenizer, surface, rule.to.baseForm), ...span };
      current = [...current.filter((entry) => !replaced.includes(entry)), word, ...rest].sort((a, b) => a.start - b.start);
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return current;
}
