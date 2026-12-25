import { and, asc, eq, gt, inArray, notInArray, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, media, mediaUnits, occurrences, serverSettings, subtitles, wordForms } from "../db/schema.js";
import { chunks } from "../import/import-subtitles.js";
import { learningLanguages, MEANING_LANGUAGES, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { aiPrompt } from "./ai-prompt.js";
import { correctablePos } from "./corrections.js";
import { inScope, type ExportScope } from "./export-scope.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { WordFileError, type WordFile, type WordReassignment } from "./word-file.js";

/**
 * Neue Wörter eines Imports, die auf eine KI warten statt gleich zu DeepL zu gehen. Der Admin lädt sie mit ihren Sätzen
 * und einer Anleitung als Datei herunter, gibt sie einer KI seiner Wahl und spielt deren Antwort ein. Bedeutungen aus
 * dem Wörterbuch haben sie schon, lernen lassen sie sich also auch, solange sie warten.
 *
 * Dazu kommen vorhandene Wörter, die der Admin zum Prüfen auswählt. Sie warten ohne Frist, bis eine Antwort kommt.
 */

/** Schlüssel in server_settings */
const KEY = "aiWaiting";
/** Schlüssel in server_settings: Wörter, die eine KI schon geprüft hat, je Sprache und Sprache der Bedeutungen (checkedKey) */
const CHECKED_KEY = "aiChecked";
/** Kommt so lange keine Antwort, geht es ohne KI weiter */
export const AI_WAIT_MS = 7 * 24 * 60 * 60_000;
/** So viele Bedeutungen aus dem Wörterbuch bekommt die KI höchstens zu sehen */
const MEANINGS_SHOWN = 6;

interface Waiting {
  /** Neue Wörter aus Importen */
  ids: number[];
  /** Letzter Import, in Millisekunden */
  since: number;
  /** Vom Admin ausgewählte vorhandene Wörter */
  chosen?: number[];
  /**
   * Davon die, denen die KI nur eine fehlende Bedeutung geben soll, je Sprache der Bedeutungen (JMdict-Code). Haben sie
   * inzwischen eine, warten sie nicht mehr, und keine Antwort ändert sie.
   */
  missing?: Record<string, number[]>;
}
type Checked = Partial<Record<string, number[]>>;
type State = Partial<Record<LearningLanguage, Waiting>>;

export interface AiWordStatus {
  language: LearningLanguage;
  words: number;
  /** So viele davon sind vorhandene Wörter, die der Admin ausgewählt hat */
  chosen: number;
  /** Folgen und Kapitel, in denen sie vorkommen */
  units: number[];
  /** Ab dann geht es mit den neuen Wörtern ohne KI weiter (ISO 8601), null = keine neuen dabei */
  until: string | null;
}

const read = async <T extends object>(db: Db, key: string): Promise<T> =>
  ((await db.select().from(serverSettings).where(eq(serverSettings.key, key)).get())?.value as T | undefined) ?? ({} as T);
const readState = (db: Db) => read<State>(db, KEY);

const change = <T extends object>(db: Db, key: string, action: (value: T) => T) =>
  db.transaction(async (tx) => {
    const value = action(await read<T>(tx, key));
    await tx.delete(serverSettings).where(eq(serverSettings.key, key)).run();
    if (Object.keys(value).length) await tx.insert(serverSettings).values({ key, value }).run();
  });
const changeState = (db: Db, action: (state: State) => State) => change(db, KEY, action);

/** Lässt weg, was `keep` nicht behält. Ohne wartende Wörter verschwindet der Eintrag der Sprache. */
function filtered(state: State, language: LearningLanguage, keep: (id: number, chosen: boolean) => boolean): State {
  const { [language]: waiting, ...rest } = state;
  const ids = waiting?.ids.filter((id) => keep(id, false)) ?? [];
  const chosen = waiting?.chosen?.filter((id) => keep(id, true)) ?? [];
  if (!waiting || !(ids.length || chosen.length)) return rest;
  return { ...rest, [language]: { ids, since: waiting.since, ...(chosen.length > 0 && { chosen }), ...missingOf(waiting, new Set(chosen)) } };
}

/** Die Einträge von `missing`, die `keep` enthält */
function missingOf(waiting: Waiting, keep: ReadonlySet<number>): Pick<Waiting, "missing"> {
  const entries = Object.entries(waiting.missing ?? {}).map(([code, ids]) => [code, ids.filter((id) => keep.has(id))] as const);
  const left = entries.filter(([, ids]) => ids.length);
  return left.length ? { missing: Object.fromEntries(left) } : {};
}

/** Welche der Wörter in dieser Sprache schon eine Bedeutung haben */
async function withMeaning(db: Db, ids: number[], code: string): Promise<Set<number>> {
  const found = new Set<number>();
  for (const batch of chunks(ids)) {
    const rows = await db.selectDistinct({ id: lemmaMeanings.lemmaId }).from(lemmaMeanings).where(and(inArray(lemmaMeanings.lemmaId, batch), eq(lemmaMeanings.language, code))).all();
    for (const row of rows) found.add(row.id);
  }
  return found;
}

const allIds = (waiting: Waiting | undefined) => [...(waiting?.ids ?? []), ...(waiting?.chosen ?? [])];
/** Auf Deutsch geprüfte Bedeutungen sagen nichts über die englischen */
const checkedKey = (language: LearningLanguage, native: NativeLanguage) => `${language}-${translationLanguage(native, language)}`;

/** Wörter in Sätzen, die eine KI prüfen kann */
const checkable = async (db: Db, language: LearningLanguage, condition: SQL | undefined): Promise<number[]> =>
  (
    await db
      .selectDistinct({ id: lemmas.id })
      .from(lemmas)
      .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .where(and(eq(lemmas.language, language), eq(lemmas.removed, false), notInArray(lemmas.pos, FUNCTION_WORD_POS), condition))
      .all()
  ).map((row) => row.id);

/** Merkt sich die Wörter eines Imports, die es vorher nicht gab. `after`: höchste ID vor dem Import */
export async function holdNewWords(db: Db, language: LearningLanguage, after: number, now = Date.now()): Promise<void> {
  const ids = await checkable(db, language, gt(lemmas.id, after));
  if (!ids.length) return;
  await changeState(db, (state) => ({ ...state, [language]: { ...state[language], ids: [...new Set([...(state[language]?.ids ?? []), ...ids])], since: now } }));
}

/**
 * Nimmt vorhandene Wörter zum Prüfen dazu, ohne `scope` alle. Was eine KI schon geprüft hat, bleibt weg, mit `onlyMissing`
 * auch, was in der eigenen Sprache schon eine Bedeutung hat.
 */
export async function chooseAiWords(
  db: Db,
  language: LearningLanguage,
  native: NativeLanguage,
  { scope, onlyMissing = false }: { scope?: ExportScope; onlyMissing?: boolean } = {},
): Promise<{ added: number; checked: number; complete: number }> {
  const code = MEANING_LANGUAGES[translationLanguage(native, language)];
  const found = await checkable(db, language, scope && inScope(scope));
  const checked = new Set((await read<Checked>(db, CHECKED_KEY))[checkedKey(language, native)]);
  const unchecked = found.filter((id) => !checked.has(id));
  const complete = onlyMissing ? await withMeaning(db, unchecked, code) : new Set<number>();
  const open = unchecked.filter((id) => !complete.has(id));
  const waitingNow = new Set(await openIds(db, language));
  const more = open.filter((id) => !waitingNow.has(id));
  await changeState(db, (state) => {
    const waiting = state[language] ?? { ids: [], since: 0 };
    const chosen = [...new Set([...(waiting.chosen ?? []), ...more])];
    if (!chosen.length) return state;
    if (onlyMissing) {
      const missing = { ...waiting.missing, [code]: [...new Set([...(waiting.missing?.[code] ?? []), ...more])] };
      return { ...state, [language]: { ...waiting, chosen, ...missingOf({ ...waiting, missing }, new Set(chosen)) } };
    }
    // Ohne Häkchen noch einmal gewählt: Jetzt darf die KI sie auch ändern
    const free = new Set(open);
    const { missing: _, ...rest } = waiting;
    return { ...state, [language]: { ...rest, chosen, ...missingOf(waiting, new Set(chosen.filter((id) => !free.has(id)))) } };
  });
  return { added: more.length, checked: found.length - unchecked.length, complete: complete.size };
}

/** Nimmt die ausgewählten vorhandenen Wörter wieder heraus, neue warten weiter */
export const dropChosenWords = (db: Db, language: LearningLanguage): Promise<void> => changeState(db, (state) => filtered(state, language, (_id, chosen) => !chosen));

/** IDs aller neuen Wörter, die DeepL auslässt, solange sie warten */
export const waitingIds = async (db: Db): Promise<Set<number>> => new Set(Object.values(await readState(db)).flatMap((waiting) => waiting.ids));

interface Place {
  occurrenceId: number;
  text: string;
  start: number;
  end: number;
  title: string;
}
interface WaitingWord {
  id: number;
  baseForm: string;
  pos: string;
  reading: string | null;
  places: Place[];
}

/** Wartende Wörter, die es noch gibt, in der Reihenfolge des Imports */
async function waitingWords(db: Db, language: LearningLanguage, range: { offset?: number; limit?: number; scope?: ExportScope; only?: ReadonlySet<number> } = {}): Promise<WaitingWord[]> {
  const open = (await openIds(db, language, range.scope)).filter((id) => !range.only || range.only.has(id));
  const offset = range.offset ?? 0;
  const words = new Map<number, WaitingWord>();
  for (const batch of chunks(open.slice(offset, range.limit === undefined ? undefined : offset + range.limit))) {
    for (const { id, baseForm, pos, reading, ...place } of await db
      .select({
        id: lemmas.id,
        baseForm: lemmas.baseForm,
        pos: lemmas.pos,
        reading: lemmas.reading,
        occurrenceId: occurrences.id,
        text: subtitles.text,
        start: occurrences.positionStart,
        end: occurrences.positionEnd,
        title: media.title,
      })
      .from(lemmas)
      .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .innerJoin(media, eq(mediaUnits.mediaId, media.id))
      .where(inArray(lemmas.id, batch))
      .orderBy(asc(lemmas.id), asc(occurrences.id))
      .all()) {
      const word = words.get(id) ?? { id, baseForm, pos, reading, places: [] };
      word.places.push(place);
      words.set(id, word);
    }
  }
  return [...words.values()];
}

/** Inzwischen entfernte Wörter und solche, die nirgends mehr vorkommen, warten auf nichts mehr. Mit `scope` nur die Wörter von dort. */
async function openIds(db: Db, language: LearningLanguage, scope?: ExportScope): Promise<number[]> {
  const found = new Set((await openPlaces(db, language, scope)).map((place) => place.lemmaId));
  return [...found].sort((a, b) => a - b);
}

async function openPlaces(db: Db, language: LearningLanguage, scope?: ExportScope): Promise<{ lemmaId: number; unitId: number }[]> {
  const found: { lemmaId: number; unitId: number }[] = [];
  const waiting = (await readState(db))[language];
  const complete = new Set<number>();
  for (const [code, ids] of Object.entries(waiting?.missing ?? {})) for (const id of await withMeaning(db, ids, code)) complete.add(id);
  for (const batch of chunks(allIds(waiting).filter((id) => !complete.has(id)))) {
    found.push(
      ...(await db
        .selectDistinct({ lemmaId: lemmas.id, unitId: mediaUnits.id })
        .from(lemmas)
        .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
        .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
        .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
        .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
        .where(and(inArray(lemmas.id, batch), eq(lemmas.removed, false), scope && inScope(scope)))
        .all()),
    );
  }
  return found;
}

export async function aiWordStatus(db: Db, scope?: ExportScope): Promise<AiWordStatus[]> {
  const state = await readState(db);
  const result: AiWordStatus[] = [];
  for (const language of learningLanguages) {
    const waiting = state[language];
    const places = waiting ? await openPlaces(db, language, scope) : [];
    if (!waiting || !places.length) continue;
    const distinct = (key: keyof (typeof places)[number]) => [...new Set(places.map((place) => place[key]))];
    const words = distinct("lemmaId");
    const chosen = new Set(waiting.chosen);
    const count = words.filter((id) => chosen.has(id)).length;
    const until = count < words.length ? new Date(waiting.since + AI_WAIT_MS).toISOString() : null;
    result.push({ language, words: words.length, chosen: count, units: distinct("unitId"), until });
  }
  return result;
}

/** Verschiedene Sätze, über alle Fundstellen verteilt. Bei seltenen Wörtern alle, oft entscheidet erst der zweite. */
function examplesOf(places: Place[]): Place[] {
  const distinct = [...new Map(places.map((place) => [`${place.text}\u0000${place.start}`, place])).values()];
  if (distinct.length <= 3) return distinct;
  return [distinct[0], distinct[Math.floor(distinct.length / 2)], distinct.at(-1)!];
}

/**
 * Anleitung und Wörter in einer Textdatei, je Wort eine Zeile JSON. null, wenn keine warten. `scope` wählt nur die Wörter
 * aus: Bedeutungen gelten überall, deshalb sieht die KI auch Sätze aus anderen Titeln.
 */
export async function exportAiWords(db: Db, language: LearningLanguage, native: NativeLanguage, range: { offset: number; limit?: number; scope?: ExportScope }): Promise<string | null> {
  const words = await waitingWords(db, language, range);
  if (!words.length) return null;
  const to = translationLanguage(native, language);
  const meanings = new Map<number, Record<string, string[]>>();
  for (const batch of chunks(words.map((word) => word.id))) {
    for (const row of await db.select().from(lemmaMeanings).where(inArray(lemmaMeanings.lemmaId, batch)).orderBy(asc(lemmaMeanings.position)).all()) {
      const own = meanings.get(row.lemmaId) ?? {};
      (own[row.language] ??= []).push(row.meaning);
      meanings.set(row.lemmaId, own);
    }
  }
  const lines = words.map(({ id, baseForm, pos, reading, places }) => {
    const own = meanings.get(id) ?? {};
    const translated = own[MEANING_LANGUAGES[to]] ?? [];
    const english = to === "en" || translated.length ? [] : (own[MEANING_LANGUAGES.en] ?? []);
    return JSON.stringify({
      id,
      word: baseForm,
      pos,
      ...(language === "ja" && { reading }),
      meanings: translated.slice(0, MEANINGS_SHOWN),
      ...(english.length > 0 && { english: english.slice(0, MEANINGS_SHOWN) }),
      count: places.length,
      sentences: examplesOf(places).map(({ occurrenceId, text, start, end, title }) => ({
        place: occurrenceId,
        title,
        text: `${text.slice(0, start)}【${text.slice(start, end)}】${text.slice(end)}`,
      })),
    });
  });
  return `${aiPrompt({ language, to, count: words.length })}\n${lines.join("\n")}\n`;
}

const texts = z.array(z.string().trim().min(1).max(500)).min(1).max(20);
const readingSchema = z.string().trim().max(100).nullish();
const answerSchema = z.object({
  id: z.int().positive(),
  word: z.string(),
  ok: z.boolean().optional(),
  remove: z.boolean().optional(),
  reading: readingSchema,
  meanings: z.array(z.string().max(500)).max(20).optional(),
  fix: z
    .array(
      z.object({
        places: z.array(z.int().positive()).min(1),
        surface: z.string().transform((text) => text.replace(/[【】]/g, "")).pipe(z.string().min(1).max(100)),
        word: z.string().trim().min(1).max(100),
        pos: z.enum(correctablePos),
        reading: readingSchema,
        meanings: texts,
      }),
    )
    .optional(),
  note: z.string().optional(),
});

/** Liest die Zeilen einer Antwort. KIs schreiben gern etwas davor, setzen Codeblöcke oder machen eine Liste daraus. */
function parseAnswer(answer: string): unknown[] {
  const listOf = (text: string): unknown[] | null => {
    try {
      const data: unknown = JSON.parse(text);
      if (Array.isArray(data)) return data;
      if (typeof data !== "object" || data === null) return null;
      return Array.isArray((data as { words?: unknown }).words) ? (data as { words: unknown[] }).words : [data];
    } catch {
      return null;
    }
  };
  const blocks = [...answer.matchAll(/```[\w-]*\s*\n([\s\S]*?)```/g)].map((match) => match[1]);
  return (blocks.length ? blocks : [answer]).flatMap(
    (block) =>
      listOf(block.trim()) ??
      block.split("\n").flatMap((line) => {
        const text = line.trim().replace(/,$/, "");
        // Eine abgebrochene Zeile zählt nicht als Antwort, das Wort wartet dann weiter
        return text.startsWith("{") ? (listOf(text) ?? []) : [];
      }),
  );
}

export type AiSkipReason = "notNew" | "invalid";

export interface AiAnswer extends WordFile {
  /** Damit erledigte Wörter, je Sprache */
  done: Map<LearningLanguage, Set<number>>;
  skipped: { baseForm: string; reason: AiSkipReason }[];
}

/** Macht aus der Antwort der KI Änderungen für importWords. Es zählen nur wartende Wörter, alles andere bleibt unberührt. */
export async function readAiAnswer(db: Db, answer: string, native: NativeLanguage): Promise<AiAnswer> {
  const entries = parseAnswer(answer.replace(/^\uFEFF/, ""));
  if (!entries.some((entry) => typeof entry === "object" && entry !== null && "id" in entry)) {
    throw new WordFileError("This is not an answer from the AI in the expected format");
  }
  // Nullzeichen kann Postgres nicht speichern
  if (entries.some((entry) => JSON.stringify(entry).includes("\\u0000"))) throw new WordFileError("This file is damaged and cannot be imported");

  const waiting = new Map<number, WaitingWord & { language: LearningLanguage }>();
  const only = new Set(entries.map((entry) => Number((entry as { id?: unknown } | null)?.id)));
  for (const language of learningLanguages) for (const word of await waitingWords(db, language, { only })) waiting.set(word.id, { ...word, language });
  const translated = new Set<string>();
  for (const batch of chunks([...waiting.keys()])) {
    for (const row of await db.selectDistinct({ id: lemmaMeanings.lemmaId, language: lemmaMeanings.language }).from(lemmaMeanings).where(inArray(lemmaMeanings.lemmaId, batch)).all()) {
      translated.add(`${row.id}:${row.language}`);
    }
  }

  const state = await readState(db);
  const onlyMissing = new Set(Object.values(state).flatMap((entry) => Object.values(entry.missing ?? {}).flat()));

  const result: AiAnswer = { reassignments: [], changes: [], done: new Map(), skipped: [] };
  const seen = new Set<number>();
  for (const entry of entries) {
    const { id, word: name } = (entry ?? {}) as { id?: unknown; word?: unknown };
    const word = waiting.get(Number(id));
    // Mit erfundener oder vertauschter ID bekäme ein anderes Wort die Bedeutung
    if (!word || word.baseForm !== name) {
      result.skipped.push({ baseForm: String(name ?? id ?? "?").slice(0, 100), reason: "notNew" });
      continue;
    }
    if (seen.has(word.id)) continue;
    const parsed = answerSchema.safeParse(entry);
    const change = parsed.success ? planAnswer(word, parsed.data, native, translated) : null;
    if (!change) {
      result.skipped.push({ baseForm: word.baseForm, reason: "invalid" });
      continue;
    }
    seen.add(word.id);
    if (onlyMissing.has(word.id)) for (const item of change.reassignments) await keepTarget(db, item);
    result.reassignments.push(...change.reassignments);
    result.changes.push(...change.changes);
    result.done.set(word.language, (result.done.get(word.language) ?? new Set()).add(word.id));
  }
  return result;
}

/** Auch das richtige Wort behält seine Bedeutung und Lesung, wenn die KI nur Fehlendes ergänzen soll */
async function keepTarget(db: Db, { language, target, native }: WordReassignment): Promise<void> {
  const known = await db
    .select({ id: lemmas.id })
    .from(lemmas)
    .where(and(eq(lemmas.language, language), eq(lemmas.baseForm, target.baseForm), eq(lemmas.pos, target.pos)))
    .get();
  if (!known || !(await withMeaning(db, [known.id], MEANING_LANGUAGES[translationLanguage(native, language)])).size) return;
  delete target.meanings;
  delete target.reading;
}

function planAnswer(word: WaitingWord & { language: LearningLanguage }, answer: z.infer<typeof answerSchema>, native: NativeLanguage, translated: ReadonlySet<string>): WordFile | null {
  const { language, baseForm, pos, places } = word;
  const key = { language, baseForm, pos, note: answer.note?.slice(0, 500) };
  const meaningLanguage = MEANING_LANGUAGES[translationLanguage(native, language)];

  const reassignments: WordReassignment[] = [];
  const moved = new Set<number>();
  for (const fix of answer.fix ?? []) {
    const listed = places.filter((place) => fix.places.includes(place.occurrenceId));
    const changes = listed.map((place) => locate(place, fix.surface));
    if (listed.length !== new Set(fix.places).size || changes.some((change) => !change)) return null;
    const groups = new Map(changes.map((change) => [`${change!.before}:${change!.after}`, change!]));
    const shownAll = examplesOf(places).every((place) => fix.places.includes(place.occurrenceId));
    for (const { before, after } of groups.values()) {
      const same = before === 0 && after === 0;
      // Die KI sieht nur einige Sätze. Mit denselben Zeichen drumherum gilt es überall, sonst nur, wenn es jeder gezeigte Satz war.
      const everywhere = !same || shownAll;
      const affected = places.filter((place) => {
        if (moved.has(place.occurrenceId)) return false;
        if (listed.includes(place)) return place.text.slice(place.start - before, place.end + after) === fix.surface;
        return everywhere && (same || (place.start >= before && place.text.slice(place.start - before, place.end + after) === fix.surface));
      });
      if (!affected.length) continue;
      for (const place of affected) moved.add(place.occurrenceId);
      reassignments.push({
        ...key,
        target: { baseForm: fix.word, pos: fix.pos, reading: fix.reading ?? undefined, meanings: fix.meanings },
        before,
        after,
        places: affected.map(({ occurrenceId, text, start, end }) => ({ occurrenceId, text, positionStart: start, positionEnd: end })),
        native,
        // Beim nächsten Import ist das Wort nicht mehr neu, die KI bekäme den Fehler also nicht noch einmal zu sehen
        remember: everywhere,
      });
    }
  }

  if (answer.remove) return { reassignments, changes: [{ ...key, removed: true }] };
  const meanings = answer.meanings?.filter((text) => text.trim()) ?? [];
  // „ok“ ohne Bedeutung in der eigenen Sprache hilft niemandem
  const isFine = (answer.ok || moved.size > 0) && translated.has(`${word.id}:${meaningLanguage}`);
  if (!meanings.length && !isFine && moved.size < places.length) return null;
  if (!meanings.length && !answer.reading) return { reassignments, changes: [] };
  return { reassignments, changes: [{ ...key, reading: answer.reading || undefined, meanings: meanings.length ? { [meaningLanguage]: meanings } : undefined }] };
}

/** Wo `surface` um diese Stelle herum steht, als Zeichen, die davor und dahinter dazukommen */
function locate({ text, start, end }: Place, surface: string): { before: number; after: number } | null {
  if (surface.trim() !== surface) return null;
  let best: { before: number; after: number; overlap: number } | null = null;
  for (let at = text.indexOf(surface); at !== -1; at = text.indexOf(surface, at + 1)) {
    const overlap = Math.min(end, at + surface.length) - Math.max(start, at);
    if (overlap > (best?.overlap ?? 0)) best = { before: start - at, after: at + surface.length - end, overlap };
  }
  return best;
}

export async function finishAiWords(db: Db, done: AiAnswer["done"], native: NativeLanguage): Promise<void> {
  await changeState(db, (state) => [...done].reduce((next, [language, ids]) => filtered(next, language, (id) => !ids.has(id)), state));
  await change<Checked>(db, CHECKED_KEY, (checked) => {
    const next = { ...checked };
    for (const [language, ids] of done) {
      const key = checkedKey(language, native);
      next[key] = [...new Set([...(next[key] ?? []), ...ids])];
    }
    return next;
  });
}

/**
 * Hakt wartende Wörter ab, die auf anderem Weg geprüft wurden, zum Beispiel mit einer Korrekturdatei. Ohne Bedeutung in der
 * eigenen Sprache wartet ein Wort weiter. Gibt zurück, wie viele es waren.
 */
export async function settleWords(db: Db, ids: ReadonlySet<number>, native: NativeLanguage): Promise<number> {
  const state = await readState(db);
  const done: AiAnswer["done"] = new Map();
  for (const language of learningLanguages) {
    const waiting = allIds(state[language]).filter((id) => ids.has(id));
    const finished = await withMeaning(db, waiting, MEANING_LANGUAGES[translationLanguage(native, language)]);
    for (const batch of chunks(waiting)) {
      for (const row of await db.select({ id: lemmas.id }).from(lemmas).where(and(inArray(lemmas.id, batch), eq(lemmas.removed, true))).all()) finished.add(row.id);
    }
    if (finished.size) done.set(language, finished);
  }
  if (done.size) await finishAiWords(db, done, native);
  return [...done.values()].reduce((sum, finished) => sum + finished.size, 0);
}

/**
 * Der Admin hakt wartende Wörter selbst ab, alle oder die aus `scope`. `process` übernimmt neue ab der höchsten ID davor,
 * damit DeepL übersetzt, was noch gar keine Bedeutung hat.
 */
export async function markChecked(
  db: Db,
  language: LearningLanguage,
  native: NativeLanguage,
  process: (language: LearningLanguage, after: number) => Promise<void>,
  scope?: ExportScope,
): Promise<number> {
  const ids = new Set(await openIds(db, language, scope));
  if (!ids.size) return 0;
  const added = ((await readState(db))[language]?.ids ?? []).filter((id) => ids.has(id));
  await finishAiWords(db, new Map([[language, ids]]), native);
  if (added.length) await process(language, added.reduce((a, b) => Math.min(a, b)) - 1);
  return ids.size;
}

/** Gibt neue Wörter frei, mit `before` nur, wenn der letzte Import älter ist. `process` übernimmt sie ab der höchsten ID davor. */
export async function releaseAiWords(
  db: Db,
  process: (language: LearningLanguage, after: number) => Promise<void>,
  filter: { language?: LearningLanguage; before?: number } = {},
): Promise<void> {
  for (const [language, { ids, since }] of Object.entries(await readState(db)) as [LearningLanguage, Waiting][]) {
    if (!ids.length || (filter.language && filter.language !== language) || (filter.before !== undefined && since > filter.before)) continue;
    await changeState(db, (state) => filtered(state, language, (id, chosen) => chosen || !ids.includes(id)));
    await process(language, Math.min(...ids) - 1);
  }
}
