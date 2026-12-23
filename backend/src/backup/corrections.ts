import { eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { Db } from "../db/index.js";
import { lemmas, wordCorrections } from "../db/schema.js";
import { chunks, selectLemmas } from "../import/import-subtitles.js";
import { learningLanguages } from "../languages.js";
import type { Backup, BackupLemma, BackupWord } from "./format.js";

type Rule = Pick<typeof wordCorrections.$inferSelect, "before" | "after" | "surface"> & { target: BackupLemma };

const keyOf = (word: { language: string; baseForm: string; pos: string }) => `${word.language}\u0000${word.pos}\u0000${word.baseForm}`;

/** Ob die Korrektur aus dieser Form entstanden ist: Ohne die Zeichen, die dazukamen oder wegfielen, sind beide gleich. */
function matches({ before, after, surface }: Rule, form: string): boolean {
  const inner = (text: string, start: number, end: number) => text.slice(Math.max(start, 0), text.length - Math.max(end, 0));
  return surface === "" || inner(surface, before, after) === inner(form, -before, -after);
}

/**
 * Wörter, die ein Admin seit dem Backup berichtigt hat, bekommen gleich das richtige Wort, wie es die Korrektur mit
 * dem Lernstand getan hat (vocabulary/corrections.ts). Das gilt nur, wenn das falsche Wort nirgends mehr vorkommt.
 */
export async function applyCorrections(db: Db, backup: Backup): Promise<Backup> {
  const rules = await findRules(db, [...backup.words, ...backup.lists.flatMap(({ language, words }) => words.map((word) => ({ ...word.lemma, language })))]);
  if (rules.size === 0) return backup;

  const words = backup.words.map((word): BackupWord => {
    // Ignoriert wurde das falsche Wort, das richtige soll nicht mit verschwinden
    if (word.status === "ignored") return word;
    const found = rules.get(keyOf(word)) ?? [];
    const { form } = word;
    if (!form) return found.length === 1 ? { ...word, ...found[0].target } : word;
    const rule = found.find((candidate) => matches(candidate, form.surface));
    return rule ? { ...word, ...rule.target, form: { ...form, surface: rule.surface || form.surface } } : word;
  });
  const lists = backup.lists.map((list) => ({
    ...list,
    words: list.words.map((word) => {
      const found = rules.get(keyOf({ ...word.lemma, language: list.language })) ?? [];
      return found.length === 1 ? { ...word, lemma: found[0].target } : word;
    }),
  }));
  return { ...backup, words, lists };
}

async function findRules(db: Db, words: { language: string; baseForm: string; pos: string }[]): Promise<Map<string, Rule[]>> {
  const wanted = new Set(words.map(keyOf));
  const ids = new Map<number, string>();
  for (const language of learningLanguages) {
    for (const lemma of await selectLemmas(db, language, words.filter((word) => word.language === language))) {
      const key = keyOf({ ...lemma, language });
      if (wanted.has(key)) ids.set(lemma.id, key);
    }
  }

  const target = alias(lemmas, "target");
  const rules = new Map<string, Rule[]>();
  for (const batch of chunks([...ids.keys()])) {
    for (const { from, before, after, surface, ...lemma } of await db
      .select({
        from: wordCorrections.fromLemmaId,
        before: wordCorrections.before,
        after: wordCorrections.after,
        surface: wordCorrections.surface,
        baseForm: target.baseForm,
        pos: target.pos,
        reading: target.reading,
        dictionaryForm: target.dictionaryForm,
        jmdictId: target.jmdictId,
      })
      .from(wordCorrections)
      .innerJoin(target, eq(target.id, wordCorrections.toLemmaId))
      .where(
        sql`${inArray(wordCorrections.fromLemmaId, batch)} AND NOT EXISTS (
          SELECT 1 FROM occurrences o JOIN word_forms f ON f.id = o.form_id WHERE f.lemma_id = ${wordCorrections.fromLemmaId}
        )`,
      )
      .all()) {
      const key = ids.get(from)!;
      // Das richtige Wort gibt es hier schon, seine Bedeutungen braucht niemand mehr
      rules.set(key, [...(rules.get(key) ?? []), { before, after, surface, target: { ...lemma, meanings: [] } }]);
    }
  }
  return rules;
}
