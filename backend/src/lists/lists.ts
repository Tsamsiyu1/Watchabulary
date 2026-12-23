import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import {
  BOOK_UNIT,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  vocabularyLists,
  vocabularyListWords,
  wordForms,
  type LearningMode,
} from "../db/schema.js";
import type { LanguageTools, ToolsFor } from "../lib/language-tools.js";
import type { TextAnalyzer } from "../lib/analyzer.js";
import { isLineIn } from "../lib/text-language.js";
import { pickMeanings, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { getLearningLanguage, getNativeLanguage } from "../users/settings.js";
import { insertLemma, selectLemmas } from "../import/import-subtitles.js";
import type { DictionaryEntry } from "../lib/japanese/dictionary.js";
import { sourceLabel } from "../review/review.js";
import { isVisible } from "../users/access.js";
import { describeWords, type JlptVocabularyItem } from "../vocabulary/jlpt-vocabulary.js";
import { stageOf } from "../vocabulary/learnable.js";

/**
 * Eigene Vokabellisten. Ein Eintrag zeigt auf eine Grundform, der Lernstand gilt deshalb wie überall für das Wort.
 * Lesungen und Bedeutungen aus einer Liste bleiben in ihr: Die der Grundform sehen alle Nutzer.
 */
export const MAX_WORDS_PER_LIST = 5000;

export class ListError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface ListDetails {
  name: string;
  description: string;
  author: string;
}

export interface VocabularyList extends ListDetails {
  id: number;
  /** Sprache der Wörter */
  language: LearningLanguage;
  words: number;
  /** Lernstand der Wörter, wie in der JLPT-Übersicht gezählt */
  learned: number;
  learning: number;
  planned: number;
}

/** Folge, aus der ein Wort stammt */
export interface WordSource {
  title: string;
  season: number | null;
  episode: number | null;
}

export interface ListVocabularyItem extends JlptVocabularyItem {
  /** ID des Eintrags in der Liste */
  listWordId: number;
  /** Die Liste gibt selbst Bedeutungen an, statt die aus dem Wörterbuch zu nehmen */
  ownMeanings: boolean;
  note: string;
  source: WordSource | null;
}

/** Ein Wort, das in eine Liste soll. Ohne `pos` wird es analysiert: 食べました kommt als 食べる in die Liste. */
export interface NewListWord {
  word: string;
  pos?: string;
  reading?: string | null;
  meanings?: string[];
  note?: string;
  source?: WordSource | null;
}

export interface AddResult {
  added: number;
  /** Schon in der Liste oder kein Wort in der Sprache der Liste */
  skipped: number;
}

/** Wortarten, die der Tokenizer vergibt */
const POS = new Set(["NOUN", "PRON", "VERB", "ADJ", "ADV", "PARTICLE", "CONJ", "DET", "PREFIX", "SUFFIX", "INTJ", "PREP", "NUM"]);

/** Listen in der Lernsprache des Nutzers, mit `id` nur diese, egal in welcher Sprache */
export async function getLists(db: Db, userId: number, mode: LearningMode, id?: number): Promise<VocabularyList[]> {
  const progress =
    mode === "lemma"
      ? sql`LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.lemma_id = lw.lemma_id`
      : sql`LEFT JOIN word_forms wf ON wf.lemma_id = lw.lemma_id
            LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND lp.form_id = wf.id`;
  const language = await getLearningLanguage(db, userId);
  return await db.rows<VocabularyList>(sql`
    WITH per_word AS (
      SELECT lw.list_id, lw.id,
        max(CASE ${stageOf(sql`lp.status`, sql`lp.card`)} WHEN 'learned' THEN 3 WHEN 'learning' THEN 2 WHEN 'planned' THEN 1 ELSE 0 END) AS best
      FROM vocabulary_list_words lw ${progress}
      WHERE lw.list_id IN (SELECT id FROM vocabulary_lists WHERE user_id = ${userId})
        ${id === undefined ? sql`` : sql`AND lw.list_id = ${id}`}
      GROUP BY lw.list_id, lw.id
    )
    SELECT vl.id, vl.language, vl.name, vl.description, vl.author, count(per_word.id) AS words,
      count(*) FILTER (WHERE best = 3) AS learned,
      count(*) FILTER (WHERE best = 2) AS learning,
      count(*) FILTER (WHERE best = 1) AS planned
    FROM vocabulary_lists vl LEFT JOIN per_word ON per_word.list_id = vl.id
    WHERE vl.user_id = ${userId} ${id === undefined ? sql`AND vl.language = ${language}` : sql`AND vl.id = ${id}`}
    GROUP BY vl.id, vl.language, vl.name, vl.description, vl.author
    ORDER BY vl.id DESC
  `);
}

/** Die Liste, falls sie diesem Nutzer gehört. Fremde Listen gibt es für ihn nicht. */
export async function getOwnList(db: Db, userId: number, id: number) {
  const list = await db.select().from(vocabularyLists).where(and(eq(vocabularyLists.id, id), eq(vocabularyLists.userId, userId))).get();
  if (!list) throw new ListError("List not found", 404);
  return list;
}

/** Neue Liste für Wörter der aktuellen Lernsprache */
export async function createList(db: Db, userId: number, details: ListDetails): Promise<number> {
  const language = await getLearningLanguage(db, userId);
  return (await db.insert(vocabularyLists).values({ ...details, userId, language }).returning({ id: vocabularyLists.id }).get()).id;
}

export async function updateList(db: Db, userId: number, id: number, { name, description, author }: ListDetails): Promise<void> {
  await getOwnList(db, userId, id);
  await db.update(vocabularyLists).set({ name, description, author }).where(eq(vocabularyLists.id, id)).run();
}

/** Löscht nur die Liste. Der Lernstand hängt an den Wörtern und bleibt. */
export async function deleteList(db: Db, userId: number, id: number): Promise<void> {
  await getOwnList(db, userId, id);
  await db.delete(vocabularyLists).where(eq(vocabularyLists.id, id)).run();
}

/** Wörter einer Liste in ihrer Reihenfolge, mit Lernstand. */
export async function getListWords(db: Db, userId: number, mode: LearningMode, listId: number): Promise<ListVocabularyItem[]> {
  await getOwnList(db, userId, listId);
  const entries = await db.select().from(vocabularyListWords).where(eq(vocabularyListWords.listId, listId)).orderBy(asc(vocabularyListWords.position)).all();
  if (entries.length === 0) return [];
  const words = new Map(
    (await describeWords(db, userId, mode, inArray(lemmas.id, sql`(SELECT lemma_id FROM vocabulary_list_words WHERE list_id = ${listId})`))).map(
      (word) => [word.lemmaId, word],
    ),
  );
  return entries.flatMap((entry) => {
    const word = words.get(entry.lemmaId);
    if (!word) return [];
    return {
      ...word,
      reading: entry.reading ?? word.reading,
      ...(entry.meanings ? { meanings: entry.meanings, baseMeanings: [] } : {}),
      listWordId: entry.id,
      ownMeanings: entry.meanings !== null,
      note: entry.note,
      source: entry.sourceTitle === null ? null : { title: entry.sourceTitle, season: entry.sourceSeason, episode: entry.sourceEpisode },
    };
  });
}

/** Bedeutungen der Grundformen, wie die Vokabelliste sie zeigt */
async function dictionaryMeanings(db: Db, lemmaIds: number[], native: NativeLanguage): Promise<Map<number, string[]>> {
  const all = new Map<number, { language: string; meaning: string }[]>();
  const rows = await db
    .select({ lemmaId: lemmaMeanings.lemmaId, language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .where(inArray(lemmaMeanings.lemmaId, lemmaIds))
    .orderBy(asc(lemmaMeanings.position))
    .all();
  for (const row of rows) all.set(row.lemmaId, [...(all.get(row.lemmaId) ?? []), row]);
  return new Map([...all].map(([lemmaId, meanings]) => [lemmaId, pickMeanings(meanings, native)]));
}

/** Was von den Angaben zum Wort abweicht und deshalb in der Liste stehen muss. */
function ownValues(
  given: { reading?: string | null; meanings?: string[] },
  lemma: { baseForm: string; reading: string | null },
  dictionary: string[] = [],
): { reading: string | null; meanings: string[] | null } {
  const reading = given.reading?.trim() || null;
  const meanings = [...new Set((given.meanings ?? []).map((m) => m.trim()).filter(Boolean))];
  return {
    reading: reading === (lemma.reading ?? lemma.baseForm) ? null : reading,
    meanings: meanings.length === 0 || JSON.stringify(meanings) === JSON.stringify(dictionary) ? null : meanings,
  };
}

interface Analysis {
  baseForm: string;
  pos: string;
  reading: string | null;
  dictionaryForm: string | null;
}

/** Grundform und Wortart. Was aus mehreren Wörtern besteht (影分身の術, 気をつける), bleibt als Ausdruck ganz. */
function analyze(tokenizer: TextAnalyzer, text: string): Analysis {
  const [unit, ...more] = tokenizer.tokenize(text).units;
  if (unit && more.length === 0 && unit.surface === text) {
    return { baseForm: unit.baseForm, pos: unit.pos, reading: unit.reading, dictionaryForm: unit.dictionaryForm };
  }
  let reading = "";
  let end = 0;
  for (const part of tokenizer.furigana(text)) {
    reading += text.slice(end, part.start) + part.reading;
    end = part.end;
  }
  return { baseForm: text, pos: "NOUN", reading: end ? reading + text.slice(end) : null, dictionaryForm: null };
}

const keyOf = ({ baseForm, pos }: { baseForm: string; pos: string }) => `${pos}\u0000${baseForm}`;

/**
 * Analysiert Wörter und schlägt unbekannte nach. Das dauert bei langen Listen und läuft deshalb vor der Transaktion,
 * denn die hält alle anderen auf. Die zurückgegebene Funktion hängt die Wörter hinten an eine Liste an.
 */
export async function prepareWords(
  db: Db,
  { tokenizer, dictionary }: LanguageTools,
  words: NewListWord[],
  native: NativeLanguage,
): Promise<(tx: Db, listId: number) => Promise<AddResult>> {
  const { language } = tokenizer;
  const wanted = words.flatMap((given) => {
    const text = given.word.normalize("NFC").trim();
    if (!isLineIn(language, text)) return [];
    const found = analyze(tokenizer, text);
    if (!given.pos || !POS.has(given.pos)) return { given, lemma: found };
    // Aus einer Datei: Das Wort steht schon in der Grundform
    return { given, lemma: { ...(found.baseForm === text ? found : { baseForm: text, reading: null, dictionaryForm: null }), pos: given.pos } };
  });

  const known = new Set((await selectLemmas(db, language, wanted.map(({ lemma }) => lemma))).map(keyOf));
  const missing = new Map(wanted.filter(({ lemma }) => !known.has(keyOf(lemma))).map(({ lemma }) => [keyOf(lemma), lemma]));
  const entries = new Map<string, DictionaryEntry | null>();
  for (const [key, { baseForm, pos, ...hint }] of missing) {
    entries.set(key, (await dictionary?.lookup(baseForm, pos, hint)) ?? null);
  }

  return async (tx, listId) => {
    for (const [key, lemma] of missing) {
      const entry = entries.get(key) ?? null;
      await insertLemma(tx, { ...lemma, language, reading: lemma.reading ?? entry?.reading ?? null }, entry);
    }
    const stored = new Map((await selectLemmas(tx, language, wanted.map(({ lemma }) => lemma))).map((row) => [keyOf(row), row]));
    const lemmaIds = [...new Set(wanted.map(({ lemma }) => stored.get(keyOf(lemma))!.id))];
    // Beim Lernen nach Formen braucht jedes Wort eine Form, auch ohne Fundstelle
    for (const { lemma } of wanted) {
      const [unit] = tokenizer.tokenize(lemma.baseForm).units;
      const grammar = unit?.surface === lemma.baseForm ? unit.grammar : [];
      await tx.insert(wordForms).values({ lemmaId: stored.get(keyOf(lemma))!.id, surface: lemma.baseForm, grammar }).onConflictDoNothing().run();
    }
    const dictionaryOf = await dictionaryMeanings(tx, lemmaIds, native);
    return await append(
      tx,
      listId,
      wanted.map(({ given, lemma }) => {
        const row = stored.get(keyOf(lemma))!;
        return { lemmaId: row.id, ...ownValues(given, row, dictionaryOf.get(row.id)), note: given.note?.trim() ?? "", source: given.source ?? null };
      }),
      words.length,
    );
  };
}

/** Hängt Wörter an die Liste an. Unbekannte legt es als Grundform an, mit den Angaben aus dem Wörterbuch. */
export async function addWords(db: Db, toolsFor: ToolsFor, userId: number, listId: number, words: NewListWord[]): Promise<AddResult> {
  const { language } = await getOwnList(db, userId, listId);
  const write = await prepareWords(db, await toolsFor(language), words, await getNativeLanguage(db, userId));
  return await db.transaction((tx) => write(tx, listId));
}

/** Nimmt Wörter aus einer Vokabelliste der App auf, auf Wunsch mit der Folge, in der sie stehen. */
export async function addVocabulary(
  db: Db,
  userId: number,
  listId: number,
  items: { kind: LearningMode; ids: number[]; mediaUnitId?: number },
): Promise<AddResult> {
  const { language } = await getOwnList(db, userId, listId);
  const unit =
    items.mediaUnitId === undefined
      ? undefined
      : await db
          .select({ title: media.title, season: mediaUnits.season, episode: mediaUnits.number, unitType: mediaUnits.type, unitTitle: mediaUnits.title })
          .from(mediaUnits)
          .innerJoin(media, eq(mediaUnits.mediaId, media.id))
          .where(and(eq(mediaUnits.id, items.mediaUnitId), isVisible(userId)))
          .get();
  // Kapitel stehen beim Titel, "Episode 3" wäre bei einem Buch falsch
  const source: WordSource | null = !unit
    ? null
    : unit.unitType === BOOK_UNIT
      ? { title: sourceLabel(unit.title, { ...unit, number: unit.episode }), season: null, episode: null }
      : { title: unit.title, season: unit.season, episode: unit.episode };
  const rows =
    items.kind === "form"
      ? await db.select({ id: wordForms.id, lemmaId: wordForms.lemmaId }).from(wordForms).innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id)).where(and(inArray(wordForms.id, items.ids), eq(lemmas.language, language))).all()
      : await db.select({ id: lemmas.id, lemmaId: lemmas.id }).from(lemmas).where(and(inArray(lemmas.id, items.ids), eq(lemmas.language, language))).all();
  const lemmaOf = new Map(rows.map((row) => [row.id, row.lemmaId]));
  const words = [...new Set(items.ids.flatMap((id) => lemmaOf.get(id) ?? []))];
  return await db.transaction((tx) =>
    append(tx, listId, words.map((lemmaId) => ({ lemmaId, reading: null, meanings: null, note: "", source })), words.length),
  );
}

type NewEntry = Pick<typeof vocabularyListWords.$inferSelect, "lemmaId" | "reading" | "meanings" | "note"> & { source: WordSource | null };

async function append(tx: Db, listId: number, entries: NewEntry[], requested: number): Promise<AddResult> {
  const present = new Set(
    (await tx.select({ lemmaId: vocabularyListWords.lemmaId }).from(vocabularyListWords).where(eq(vocabularyListWords.listId, listId)).all()).map(
      (row) => row.lemmaId,
    ),
  );
  const count = present.size;
  const fresh = entries.filter(({ lemmaId }) => !present.has(lemmaId) && present.add(lemmaId));
  if (count + fresh.length > MAX_WORDS_PER_LIST) throw new ListError(`A list can hold up to ${MAX_WORDS_PER_LIST} words`);
  const last = await tx
    .select({ position: vocabularyListWords.position })
    .from(vocabularyListWords)
    .where(eq(vocabularyListWords.listId, listId))
    .orderBy(desc(vocabularyListWords.position))
    .limit(1)
    .get();
  const start = (last?.position ?? 0) + 1;
  const values = fresh.map(({ source, ...entry }, index) => ({
    ...entry,
    listId,
    position: start + index,
    sourceTitle: source?.title ?? null,
    sourceSeason: source?.season ?? null,
    sourceEpisode: source?.episode ?? null,
  }));
  for (let i = 0; i < values.length; i += 500) await tx.insert(vocabularyListWords).values(values.slice(i, i + 500)).run();
  return { added: fresh.length, skipped: requested - fresh.length };
}

const isEntry = (listId: number, id: number) => and(eq(vocabularyListWords.listId, listId), eq(vocabularyListWords.id, id));

/** Lesung, Bedeutungen und Notiz nur für diese Liste ändern. Leere Bedeutungen heißen: wieder die aus dem Wörterbuch. */
export async function updateListWord(
  db: Db,
  userId: number,
  listId: number,
  id: number,
  change: { reading: string | null; meanings: string[]; note: string },
): Promise<void> {
  await getOwnList(db, userId, listId);
  const lemma = await db
    .select({ id: lemmas.id, baseForm: lemmas.baseForm, reading: lemmas.reading })
    .from(vocabularyListWords)
    .innerJoin(lemmas, eq(vocabularyListWords.lemmaId, lemmas.id))
    .where(isEntry(listId, id))
    .get();
  if (!lemma) throw new ListError("Word not found", 404);
  const dictionary = (await dictionaryMeanings(db, [lemma.id], await getNativeLanguage(db, userId))).get(lemma.id);
  await db
    .update(vocabularyListWords)
    .set({ ...ownValues(change, lemma, dictionary), note: change.note.trim() })
    .where(isEntry(listId, id))
    .run();
}

export async function removeListWord(db: Db, userId: number, listId: number, id: number): Promise<void> {
  await getOwnList(db, userId, listId);
  const removed = await db.delete(vocabularyListWords).where(isEntry(listId, id)).returning({ id: vocabularyListWords.id }).get();
  if (!removed) throw new ListError("Word not found", 404);
}
