import { asc, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, media, mediaUnits, occurrences, serverSettings, subtitles, wordForms } from "../db/schema.js";
import type { Dictionary, DictionaryEntry } from "../lib/japanese/dictionary.js";
import { isPotentialOf, type LearningUnit, type Tokenizer } from "../lib/japanese/tokenize.js";

/** Erhöhen, wenn Grammatikerkennung oder Wahl des Eintrags besser werden. */
export const WORD_DATA_VERSION = 1;
const KEY = "wordDataVersion";

const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Bringt schon importierte japanische Wörter einmalig auf den Stand der aktuellen
 * Analyse: Grammatik der Formen und der passende Eintrag bei gleich klingenden
 * Wörtern (いる = 居る, nicht 射る). Lernstand und von Hand geänderte
 * Bedeutungen bleiben. Mit `force` noch einmal, auch wenn es schon lief. Gibt die Zahl der Wörter mit neuer Bedeutung zurück.
 */
export async function refreshWords(
  db: Db,
  tokenizer: Tokenizer,
  dictionary: Dictionary,
  onProgress: (percent: number) => void = () => {},
  options: { force?: boolean } = {},
): Promise<number> {
  const done = (await db.select().from(serverSettings).where(eq(serverSettings.key, KEY)).get())?.value;
  if (!options.force && typeof done === "number" && done >= WORD_DATA_VERSION) return 0;

  // 1. Untertitel neu analysieren und den gespeicherten Vorkommen zuordnen
  const stored = new Map<number, { formId: number; lemmaId: number; start: number; surface: string; baseForm: string }[]>();
  for (const row of await db
    .select({
      subtitleId: occurrences.subtitleId,
      formId: wordForms.id,
      lemmaId: wordForms.lemmaId,
      start: occurrences.positionStart,
      surface: wordForms.surface,
      baseForm: lemmas.baseForm,
    })
    .from(occurrences)
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .all()) {
    const list = stored.get(row.subtitleId) ?? [];
    list.push(row);
    stored.set(row.subtitleId, list);
  }

  const grammar = new Map<number, string[]>();
  const spellings = new Map<number, Map<string, number>>();
  const readings = new Map<number, string | null>();
  const lines = await db
    .select({ id: subtitles.id, text: subtitles.text })
    .from(subtitles)
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(eq(media.language, tokenizer.language))
    .orderBy(asc(subtitles.id))
    .all();
  for (const [index, line] of lines.entries()) {
    if (index % 100 === 0) {
      onProgress(Math.floor((index / lines.length) * 50));
      await pause();
    }
    const units = new Map<number, LearningUnit>(tokenizer.tokenize(line.text).units.map((unit) => [unit.start, unit]));
    for (const { formId, lemmaId, start, surface, baseForm } of stored.get(line.id) ?? []) {
      const unit = units.get(start);
      // Von Hand berichtigte Wörter bleiben, wie sie sind
      if (!unit || unit.surface !== surface || unit.baseForm !== baseForm) continue;
      if (!grammar.has(formId)) grammar.set(formId, unit.grammar);
      if (!unit.dictionaryForm) continue;
      const counts = spellings.get(lemmaId) ?? new Map<string, number>();
      counts.set(unit.dictionaryForm, (counts.get(unit.dictionaryForm) ?? 0) + 1);
      spellings.set(lemmaId, counts);
      if (unit.pos === "VERB" && !readings.has(lemmaId)) readings.set(lemmaId, unit.reading);
    }
  }

  // 2. Einträge neu wählen, außer jemand hat die Bedeutung von Hand geändert
  const words = await db.select().from(lemmas).where(eq(lemmas.language, tokenizer.language)).all();
  const meanings = new Map<number, string[]>();
  for (const row of await db.select().from(lemmaMeanings).orderBy(asc(lemmaMeanings.position)).all()) {
    meanings.set(row.lemmaId, [...(meanings.get(row.lemmaId) ?? []), row.meaning]);
  }
  const texts = (entry: DictionaryEntry | null | undefined) => JSON.stringify(entry?.meanings.map((m) => m.text) ?? []);
  const replaced = new Map<number, DictionaryEntry>();
  // Ohne passende Fundstelle, etwa bei von Hand berichtigten Wörtern, bleibt die bisherige Schreibung
  const spellingOf = (word: { id: number; dictionaryForm: string | null }) =>
    [...(spellings.get(word.id) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? word.dictionaryForm;
  for (const [index, word] of words.entries()) {
    if (index % 100 === 0) onProgress(50 + Math.floor((index / words.length) * 50));
    const current = meanings.get(word.id);
    if (current && !word.jmdictId) continue;
    const next = await dictionary.lookup(word.baseForm, word.pos, { dictionaryForm: spellingOf(word), reading: word.reading });
    if (!next?.meanings.length || next.jmdictId === word.jmdictId) continue;
    if (current) {
      const before = await dictionary.entry?.(word.jmdictId!, word.baseForm, word.pos);
      if (texts(before) !== JSON.stringify(current)) continue;
    }
    replaced.set(word.id, next);
  }

  // 3. In einem Schritt schreiben
  await db.transaction(async (tx) => {
    for (const [id, tags] of grammar) await tx.update(wordForms).set({ grammar: tags }).where(eq(wordForms.id, id)).run();
    for (const word of words) {
      const dictionaryForm = spellingOf(word);
      const entry = replaced.get(word.id);
      // 待てる hatte bisher die Lesung von 待つ
      // Beim ersten Mal nötig, danach kann die Lesung von Hand geändert sein
      const reading = !options.force && word.reading && readings.get(word.id) && dictionaryForm && isPotentialOf(word.baseForm, dictionaryForm) ? readings.get(word.id)! : word.reading;
      await tx.update(lemmas)
        .set({ dictionaryForm, reading, ...(entry ? { jmdictId: entry.jmdictId } : {}) })
        .where(eq(lemmas.id, word.id))
        .run();
      if (!entry) continue;
      await tx.delete(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, word.id)).run();
      await tx.insert(lemmaMeanings)
        .values(entry.meanings.map((m, position) => ({ lemmaId: word.id, language: m.language, meaning: m.text, position })))
        .onConflictDoNothing()
        .run();
    }
    await tx.delete(serverSettings).where(eq(serverSettings.key, KEY)).run();
    await tx.insert(serverSettings).values({ key: KEY, value: WORD_DATA_VERSION }).run();
  });
  return replaced.size;
}
