import { and, eq, isNull, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import type { Dictionary, DictionaryEntry } from "../lib/japanese/dictionary.js";

const BATCH = 200;

/**
 * Trägt Bedeutungen und Lesungen für Wörter einer Sprache nach, die ohne Wörterbuch
 * importiert wurden. Gibt zurück, wie viele Wörter eine Bedeutung bekamen.
 */
export async function fillMeanings(
  db: Db,
  language: LearningLanguage,
  dictionary: Dictionary,
  onProgress: (percent: number) => void = () => {},
): Promise<number> {
  const missing = await db
    .select({ id: lemmas.id, baseForm: lemmas.baseForm, pos: lemmas.pos, dictionaryForm: lemmas.dictionaryForm, reading: lemmas.reading })
    .from(lemmas)
    .where(sql`${lemmas.language} = ${language} AND NOT EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = ${lemmas.id})`)
    .all();

  let filled = 0;
  for (let i = 0; i < missing.length; i += BATCH) {
    const found: { id: number; entry: DictionaryEntry }[] = [];
    for (const { id, baseForm, pos, ...hint } of missing.slice(i, i + BATCH)) {
      const entry = await dictionary.lookup(baseForm, pos, hint);
      if (entry?.meanings.length) found.push({ id, entry });
    }
    await db.transaction(async (tx) => {
      for (const { id, entry } of found) {
        const updated = await tx.update(lemmas).set({ jmdictId: entry.jmdictId }).where(eq(lemmas.id, id)).returning({ id: lemmas.id }).get();
        // Inzwischen gelöscht
        if (!updated) continue;
        if (entry.reading) {
          await tx.update(lemmas).set({ reading: entry.reading }).where(and(eq(lemmas.id, id), isNull(lemmas.reading))).run();
        }
        await tx.insert(lemmaMeanings)
          .values(entry.meanings.map((m, position) => ({ lemmaId: id, language: m.language, meaning: m.text, position })))
          .onConflictDoNothing()
          .run();
        filled++;
      }
    });
    onProgress(Math.floor(((i + BATCH) / missing.length) * 100));
  }
  return filled;
}
