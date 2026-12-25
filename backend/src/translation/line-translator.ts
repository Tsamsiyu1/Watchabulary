import { and, asc, desc, eq, gt, inArray, like, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, lineTranslations, media, mediaUnits, occurrences, subtitles, wordForms } from "../db/schema.js";
import { MEANING_LANGUAGES, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { isVisible } from "../users/access.js";
import { getSentenceWords, type SentenceWord } from "../vocabulary/sentence-words.js";
import type { SentencePair, SentenceSource } from "../review/sentence-choice.js";
import { DeeplError, MAX_TEXTS, type DeeplClient, type Patience } from "./deepl.js";
import { fitsMeaning, groupByMeaning } from "./meaning-fit.js";

/** So viele Zeilen davor und danach gehen als Kontext mit */
const LINES_BEFORE = 3;
const LINES_AFTER = 2;
/** So viele verschiedene Sätze übersetzt der Vorschlag für ein Wort ohne Bedeutung */
const SENTENCES_FOR_WORD = 3;
/**
 * Für so viele Bedeutungen zeigt die Karte einen Satz, die häufigsten zuerst. Mit dem Satz oben sind es höchstens drei,
 * weitere Bedeutungen stehen ohne Satz da.
 */
const MEANING_EXAMPLES = 2;
/** Häufige Wörter stehen in sehr vielen Zeilen, so weit wird gesucht */
const MAX_LINES = 500;

export interface LineTranslation {
  /** Die ganze Untertitelzeile */
  sentence: string;
  /** Das Wort, wie es in dieser Zeile gemeint ist. `null`, wenn DeepL stattdessen ein anderes Wort der Zeile markiert hat */
  word: string | null;
  /** Wo es in der übersetzten Zeile steht, von/bis. Leer, wenn DeepL es dort nicht zuordnen konnte */
  marks: [start: number, end: number][];
  /** Bedeutungen aus dem Wörterbuch, die dazu passen. `null`, wenn es dort keine zum Vergleichen gibt */
  fits: string[] | null;
}

/** Ein Satz mit dem Wort darin, im Original und übersetzt */
export interface TranslatedExample extends Pick<LineTranslation, "sentence" | "marks"> {
  word: string;
  text: string;
  positionStart: number;
  positionEnd: number;
}

/** Sätze, in denen eine Vokabel dasselbe heißt */
export interface SentenceMeaning {
  meaning: string;
  inDictionary: boolean;
  /** Übersetzte Sätze mit dieser Bedeutung, gleichlautende zählen einmal */
  count: number;
  examples: TranslatedExample[];
}

/** Ein Wort ohne Bedeutung mit dem Satz, in dem es steht */
export interface UnknownWord {
  id: number;
  baseForm: string;
  subtitleId: number;
  text: string;
  start: number;
  end: number;
}

interface Line {
  id: number;
  mediaUnitId: number;
  startTime: number;
  text: string;
}

/** DeepL macht aus einem Wort gern einen Satz mit Punkt. */
const withoutDot = (translation: string) => translation.replace(/(?<!\.)\.$/, "");

/** Zeilenumbrüche im Untertitel sind nur Layout. Im Japanischen steht dort kein Leerzeichen. */
const oneLine = (text: string, language: LearningLanguage) => text.replace(/\s*\n\s*/g, language === "ja" ? "" : " ");

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const escapeXml = (text: string) => text.replace(/[&<>]/g, (char) => ENTITIES[char]);
const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescapeXml = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => NAMED[name]);

/** Die Zeile für DeepL mit markiertem Wort */
const markedSource = (text: string, { start, end }: { start: number; end: number }, language: LearningLanguage) =>
  oneLine(`${escapeXml(text.slice(0, start))}<w>${escapeXml(oneLine(text.slice(start, end), language))}</w>${escapeXml(text.slice(end))}`, language);

/** Zerlegt "Er <w>steht</w> früh <w>auf</w>." in den Satz, das Wort "steht … auf" und seine Stellen. */
function parseMarked(xml: string): { sentence: string; word: string; marks: [number, number][] } {
  let sentence = "";
  const marks: [number, number][] = [];
  for (const [i, piece] of xml.split(/<w>(.*?)<\/w>/s).entries()) {
    const text = unescapeXml(piece.replace(/<\/?w\s*\/?>/g, ""));
    // Leerzeichen am Rand gehören nicht zum Wort
    const start = sentence.length + (text.length - text.trimStart().length);
    if (i % 2 && text.trim()) marks.push([start, start + text.trim().length]);
    sentence += text;
  }
  return { sentence, word: marks.map(([start, end]) => sentence.slice(start, end)).join(" … "), marks };
}

/** Ging die Markierung verloren oder umfasst sie plötzlich den ganzen Satz, bleibt nur das Wort für sich. */
const isLost = (translation: { sentence: string; word: string }, surface: string, sentence: string) =>
  !translation.word || (translation.word === translation.sentence && surface.length * 2 < sentence.length);

/** Schlüssel in line_translations für die Zeile mit dem Wort an dieser Stelle markiert */
export const markedKey = (start: number, end: number) => `<w>${start}:${end}</w>`;

/** Als Bedeutung steht ein Wort ohne den Artikel aus dem Satz */
const withoutArticle = (text: string) => text.replace(/^(the|an?|der|die|das|den|dem|des|ein|eine[nmrs]?)\s+(?=\S)/i, "");

const randomOf = <T>(list: T[]): T | undefined => list[Math.floor(Math.random() * list.length)];

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** So lange wartet eine Aufgabe auf DeepL. Danach kommt eine andere, die Übersetzung wird trotzdem noch gespeichert. */
const SENTENCE_TIMEOUT_MS = 4_000;

/** Einträge in line_translations für die ganze Zeile, nicht nur für ein Wort daraus */
const isWholeLine = or(eq(lineTranslations.surface, ""), like(lineTranslations.surface, "<w>%"));

/** Der übersetzte Satz, null, wenn DeepL ihn nur unübersetzt zurückgegeben hat */
function sentenceFrom(translation: string, text: string, { from }: Languages): string | null {
  const { sentence } = parseMarked(translation);
  const result = oneLine(sentence, "en").trim();
  return !result || CJK.test(result) || result === oneLine(text, from).trim() ? null : result;
}

interface Languages {
  from: LearningLanguage;
  to: NativeLanguage;
}

/**
 * Übersetzt Untertitelzeilen und einzelne Wörter darin. Jedes Ergebnis wird
 * gespeichert, damit es nur einmal zum Kontingent zählt.
 */
export function createLineTranslator(db: Db) {
  /** Laufende Anfragen, damit zwei gleichzeitige Karten nicht doppelt übersetzen */
  const pending = new Map<string, Promise<string>>();

  async function context(line: Line, language: LearningLanguage): Promise<{ before: string[]; after: string[] }> {
    const near = async (later: boolean) =>
      (await db
        .select({ text: subtitles.text })
        .from(subtitles)
        .where(
          and(
            eq(subtitles.mediaUnitId, line.mediaUnitId),
            later ? gt(subtitles.startTime, line.startTime) : lt(subtitles.startTime, line.startTime),
          ),
        )
        .orderBy(later ? asc(subtitles.startTime) : desc(subtitles.startTime))
        .limit(later ? LINES_AFTER : LINES_BEFORE)
        .all())
        .map((row) => oneLine(row.text, language));
    return { before: (await near(false)).reverse(), after: await near(true) };
  }

  /** `surface`: siehe line_translations */
  function translate(deepl: DeeplClient, subtitleId: number, surface: string, text: string, around: string[], languages: Languages, options?: { xml: boolean }): Promise<string> {
    const key = `${subtitleId}:${languages.to}:${surface}`;
    const running = pending.get(key);
    if (running) return running;
    const job = deepl
      .translate(text, around.join("\n"), languages, options)
      .then(async (translation) => {
        // Der Untertitel kann inzwischen gelöscht oder ersetzt worden sein
        if (await db.select({ id: subtitles.id }).from(subtitles).where(eq(subtitles.id, subtitleId)).get()) {
          await db.insert(lineTranslations).values({ subtitleId, surface, language: languages.to, translation }).onConflictDoNothing().run();
        }
        return translation;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }

  /** Schon gespeicherte Übersetzungen einer Zeile, je Wort oder Stelle darin */
  async function savedFor(subtitleId: number, language: NativeLanguage, surfaces: string[]): Promise<Map<string, string>> {
    const rows = await db
      .select({ surface: lineTranslations.surface, translation: lineTranslations.translation })
      .from(lineTranslations)
      .where(
        and(
          eq(lineTranslations.subtitleId, subtitleId),
          eq(lineTranslations.language, language),
          inArray(lineTranslations.surface, surfaces),
        ),
      )
      .all();
    return new Map(rows.map((row) => [row.surface, row.translation]));
  }

  /**
   * Übersetzt die Zeile mit markiertem Wort. DeepL lässt die Markierung um das stehen, was in der Übersetzung daraus
   * wurde. So stammen Satz und Wort aus derselben Übersetzung und meinen dasselbe.
   */
  async function marked(deepl: DeeplClient, found: Line, position: { start: number; end: number }, languages: Languages) {
    const { start, end } = position;
    const surface = oneLine(found.text.slice(start, end), languages.from);
    // Dasselbe Wort kann zweimal in der Zeile stehen, deshalb zählt die Stelle
    const key = markedKey(start, end);
    const saved = await savedFor(found.id, languages.to, [key, surface]);
    const { before, after } = await context(found, languages.from);
    const source = markedSource(found.text, position, languages.from);
    const translation = parseMarked(
      saved.get(key) ?? (await translate(deepl, found.id, key, source, [...before, ...after], languages, { xml: true })),
    );

    const sentence = oneLine(found.text, languages.from);
    if (!isLost(translation, surface, sentence)) return { ...translation, word: withoutDot(translation.word), surface };
    const alone = saved.get(surface) ?? (await translate(deepl, found.id, surface, surface, [...before, sentence, ...after], languages));
    return { sentence: translation.sentence, word: withoutDot(alone), marks: [], surface };
  }

  /**
   * Bedeutungen aus dem Wörterbuch, die zur Übersetzung im Satz passen. `null`, wenn es nichts zu vergleichen gibt.
   * `misplaced`: Es passt keine, aber die eines anderen Worts. In うん、いるよ („Ja, ich bin da“) markiert DeepL für いる das „Ja“ von うん.
   */
  async function fitting(subtitleId: number, start: number, word: string, native: NativeLanguage, to: NativeLanguage): Promise<{ fits: string[] | null; misplaced: boolean }> {
    const words = await getSentenceWords(db, subtitleId, native);
    const entry = words.find((candidate) => candidate.start === start);
    const unknown = { fits: null, misplaced: false };
    if (!entry || entry.functionWord) return unknown;
    // Fehlt die eigene Sprache im Wörterbuch, stehen dort englische Bedeutungen. Mit denen lässt sich nichts vergleichen.
    const comparable = await db
      .select({ id: lemmaMeanings.id })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(lemmaMeanings, eq(lemmaMeanings.lemmaId, wordForms.lemmaId))
      .where(and(eq(occurrences.subtitleId, subtitleId), eq(occurrences.positionStart, start), eq(lemmaMeanings.language, MEANING_LANGUAGES[to])))
      .limit(1)
      .get();
    if (!comparable) return unknown;
    const fitsOf = (candidate: SentenceWord) => [...new Set([...candidate.meanings, ...candidate.baseMeanings])].filter((meaning) => fitsMeaning(word, meaning, to));
    const fits = fitsOf(entry);
    const misplaced = !fits.length && words.some((other) => other.lemmaId !== entry.lemmaId && !other.functionWord && fitsOf(other).length > 0);
    return { fits, misplaced };
  }

  /**
   * Übersetzung einer Zeile und des Wortes an dieser Stelle. `null`, wenn dort kein Wort steht:
   * So lässt sich über die Route nichts Beliebiges übersetzen.
   */
  async function line(
    deepl: DeeplClient,
    subtitleId: number,
    position: { start: number; end: number },
    native: NativeLanguage,
  ): Promise<LineTranslation | null> {
    const found = await db
      .select({ id: subtitles.id, mediaUnitId: subtitles.mediaUnitId, startTime: subtitles.startTime, text: subtitles.text, language: media.language })
      .from(subtitles)
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .innerJoin(media, eq(mediaUnits.mediaId, media.id))
      .where(eq(subtitles.id, subtitleId))
      .get();
    const occurrence = await db
      .select({ id: occurrences.id })
      .from(occurrences)
      .where(
        and(
          eq(occurrences.subtitleId, subtitleId),
          eq(occurrences.positionStart, position.start),
          eq(occurrences.positionEnd, position.end),
        ),
      )
      .get();
    if (!found || !occurrence) return null;

    const languages = { from: found.language, to: translationLanguage(native, found.language) };
    const { sentence, word, marks } = await marked(deepl, found, position, languages);
    const { fits, misplaced } = await fitting(subtitleId, position.start, word, native, languages.to);
    return misplaced ? { sentence, word: null, marks: [], fits: null } : { sentence, word, marks, fits };
  }

  /**
   * Was die Vokabel an dieser Stelle in den Sätzen heißt, die der Nutzer sehen darf. Nimmt nur schon übersetzte Sätze,
   * kostet also nichts. Wird jedes Mal neu berechnet, damit umgehängte Fundstellen sofort richtig zählen.
   */
  async function meanings(subtitleId: number, start: number, native: NativeLanguage, userId: number): Promise<SentenceMeaning[]> {
    const target = await db
      .select({ id: lemmas.id, language: lemmas.language, text: subtitles.text })
      .from(occurrences)
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
      .where(and(eq(occurrences.subtitleId, subtitleId), eq(occurrences.positionStart, start)))
      .get();
    if (!target) return [];
    const to = translationLanguage(native, target.language);

    const alone = alias(lineTranslations, "alone");
    const rows = await db
      .select({
        subtitleId: subtitles.id,
        text: subtitles.text,
        positionStart: occurrences.positionStart,
        positionEnd: occurrences.positionEnd,
        translation: lineTranslations.translation,
        alone: alone.translation,
      })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
      .innerJoin(
        lineTranslations,
        and(
          eq(lineTranslations.subtitleId, subtitles.id),
          eq(lineTranslations.language, to),
          sql`${lineTranslations.surface} = '<w>' || ${occurrences.positionStart} || ':' || ${occurrences.positionEnd} || '</w>'`,
        ),
      )
      .leftJoin(alone, and(eq(alone.subtitleId, subtitles.id), eq(alone.language, to), eq(alone.surface, wordForms.surface)))
      .where(and(eq(wordForms.lemmaId, target.id), isVisible(userId)))
      .orderBy(asc(occurrences.id))
      .limit(MAX_LINES)
      .all();

    const known = (
      await db
        .select({ meaning: lemmaMeanings.meaning })
        .from(lemmaMeanings)
        .where(and(eq(lemmaMeanings.lemmaId, target.id), eq(lemmaMeanings.language, MEANING_LANGUAGES[to])))
        .orderBy(asc(lemmaMeanings.position))
        .all()
    ).map((row) => row.meaning);

    const examples = new Map<string, TranslatedExample>();
    for (const { subtitleId: id, translation, alone: single, ...place } of rows) {
      const surface = oneLine(place.text.slice(place.positionStart, place.positionEnd), target.language);
      const sentence = oneLine(place.text, target.language);
      const parsed = parseMarked(translation);
      const lost = isLost(parsed, surface, sentence);
      if (lost && !single) continue;
      const example = { ...place, sentence: parsed.sentence, word: withoutDot(lost ? single! : parsed.word), marks: lost ? [] : parsed.marks };
      const key = `${sentence}:${place.positionStart}`;
      if (examples.has(key)) continue;
      // Die Übersetzung eines anderen Worts ist keine eigene Bedeutung
      const listed = known.some((meaning) => fitsMeaning(example.word, meaning, to));
      if (!listed && (await fitting(id, place.positionStart, example.word, native, to)).misplaced) continue;
      examples.set(key, example);
    }

    return groupByMeaning([...examples.values()], known, to).map(({ items, ...group }, index) => ({
      ...group,
      count: items.length,
      // Der Satz, um den es geht, steht schon auf der Karte
      examples: index < MEANING_EXAMPLES ? [randomOf(items.filter((item) => item.text !== target.text)) ?? items[0]] : [],
    }));
  }

  /** Die Grundform für sich übersetzt, mit dieser Zeile als Kontext */
  async function alone(deepl: DeeplClient, found: Line, baseForm: string, languages: Languages): Promise<string> {
    const saved = (await savedFor(found.id, languages.to, [baseForm])).get(baseForm);
    if (saved !== undefined) return withoutDot(saved);
    const { before, after } = await context(found, languages.from);
    const around = [...before, oneLine(found.text, languages.from), ...after];
    return withoutDot(await translate(deepl, found.id, baseForm, baseForm, around, languages));
  }

  /** Die ersten Zeilen, in denen eine Vokabel vorkommt */
  const linesOf = (lemmaId: number, limit: number) =>
    db
      .select({
        id: subtitles.id,
        mediaUnitId: subtitles.mediaUnitId,
        startTime: subtitles.startTime,
        text: subtitles.text,
        baseForm: lemmas.baseForm,
        language: lemmas.language,
        start: occurrences.positionStart,
        end: occurrences.positionEnd,
      })
      .from(lemmas)
      .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .where(eq(lemmas.id, lemmaId))
      .orderBy(asc(occurrences.id))
      .limit(limit)
      .all();

  /** Übersetzt gebündelt, was noch nicht gespeichert ist, und speichert jedes Bündel sofort. Bezahlt wird so nichts doppelt. */
  async function translateMissing(deepl: DeeplClient, items: { subtitleId: number; surface: string; text: string }[], languages: Languages, options: { xml?: boolean; patience?: Patience }) {
    const keyOf = (item: { subtitleId: number; surface: string }) => `${item.subtitleId}:${item.surface}`;
    const result = new Map<string, string>();
    const missing = new Map<string, (typeof items)[number]>();
    for (let i = 0; i < items.length; i += MAX_TEXTS) {
      const some = items.slice(i, i + MAX_TEXTS);
      const rows = await db
        .select({ subtitleId: lineTranslations.subtitleId, surface: lineTranslations.surface, translation: lineTranslations.translation })
        .from(lineTranslations)
        .where(
          and(
            eq(lineTranslations.language, languages.to),
            inArray(lineTranslations.subtitleId, some.map((item) => item.subtitleId)),
            inArray(lineTranslations.surface, some.map((item) => item.surface)),
          ),
        )
        .all();
      for (const row of rows) result.set(keyOf(row), row.translation);
      for (const item of some) if (!result.has(keyOf(item))) missing.set(keyOf(item), item);
    }

    const open = [...missing.values()];
    for (let i = 0; i < open.length; i += MAX_TEXTS) {
      const batch = open.slice(i, i + MAX_TEXTS);
      const translations = await deepl.translateMany(batch.map((item) => item.text), languages, options);
      const done = batch.flatMap(({ subtitleId, surface }, n) => {
        const translation = translations[n];
        return translation === null ? [] : [{ subtitleId, surface, language: languages.to, translation }];
      });
      for (const row of done) result.set(keyOf(row), row.translation);
      // Untertitel können inzwischen gelöscht oder ersetzt worden sein
      const existing = new Set(
        (await db.select({ id: subtitles.id }).from(subtitles).where(inArray(subtitles.id, batch.map((item) => item.subtitleId))).all()).map((row) => row.id),
      );
      const rows = done.filter((row) => existing.has(row.subtitleId));
      if (rows.length) await db.insert(lineTranslations).values(rows).onConflictDoNothing().run();
    }
    return (subtitleId: number, surface: string) => result.get(keyOf({ subtitleId, surface }));
  }

  /**
   * Bedeutungen für Wörter ohne Wörterbucheintrag, denen man ohne Nachsehen trauen kann: Für sich übersetzt heißen sie
   * dasselbe wie im Satz. Wer fehlt, braucht einen Menschen. Die Nachbarzeilen gehen hier nicht mit, weil DeepL nur
   * einen Kontext je Anfrage kennt.
   */
  async function checkMany(deepl: DeeplClient, words: UnknownWord[], from: LearningLanguage, to: NativeLanguage, patience?: Patience): Promise<Map<number, string>> {
    const languages = { from, to };
    const inSentence = await translateMissing(
      deepl,
      words.map((word) => ({ subtitleId: word.subtitleId, surface: markedKey(word.start, word.end), text: markedSource(word.text, word, from) })),
      languages,
      { xml: true, patience },
    );
    const alone = await translateMissing(
      deepl,
      words.map(({ subtitleId, baseForm }) => ({ subtitleId, surface: baseForm, text: baseForm })),
      languages,
      { patience },
    );

    const found = new Map<number, string>();
    for (const { id, baseForm, subtitleId, text, start, end } of words) {
      const translated = inSentence(subtitleId, markedKey(start, end));
      const meaning = withoutDot(alone(subtitleId, baseForm) ?? "");
      if (!translated || !meaning) continue;
      const parsed = parseMarked(translated);
      if (isLost(parsed, oneLine(text.slice(start, end), from), oneLine(text, from))) continue;
      // Unübersetzt Zurückgegebenes stimmt mit sich selbst überein, sagt aber nichts
      if (CJK.test(meaning) || (from !== "ja" && meaning.toLowerCase() === baseForm.toLowerCase())) continue;
      if (fitsMeaning(withoutDot(parsed.word), meaning, to)) found.set(id, meaning);
    }
    return found;
  }

  /**
   * Vorschlag für ein Wort ohne Wörterbucheintrag, aus den ersten Sätzen, in denen es vorkommt. Heißt es dort
   * Verschiedenes, sind es mehrere Bedeutungen. Der erste Satz ist der aus der Wortliste der Server-Einstellungen.
   * `null`, wenn es das Wort nicht gibt oder es nirgends vorkommt.
   */
  async function word(deepl: DeeplClient, lemmaId: number, native: NativeLanguage): Promise<{ meanings: string[]; examples: TranslatedExample[] } | null> {
    const rows = await linesOf(lemmaId, MAX_LINES);
    const lines = [...new Map([...rows].reverse().map((row) => [row.text, row])).values()].reverse().slice(0, SENTENCES_FOR_WORD);
    if (!lines.length) return null;

    const [first] = lines;
    const { baseForm, language } = first;
    const languages = { from: language, to: translationLanguage(native, language) };
    const examples = await Promise.all(
      lines.map(async (found) => {
        const { sentence, word, marks, surface } = await marked(deepl, found, found, languages);
        return { surface, example: { text: found.text, positionStart: found.start, positionEnd: found.end, sentence, word, marks } };
      }),
    );
    const groups = groupByMeaning(examples.map(({ example }) => example), [], languages.to);

    // Als Bedeutung ist die Grundform schöner ("sleep" statt "slept"), aber nur, wenn sie dasselbe meint
    const base = examples.some(({ surface }) => surface !== baseForm) ? await alone(deepl, first, baseForm, languages) : null;
    return {
      meanings: [...new Set(groups.map(({ meaning }) => (base && fitsMeaning(meaning, base, languages.to) ? base : withoutArticle(meaning))))],
      examples: examples.map(({ example }) => example),
    };
  }

  /**
   * Übersetzte Sätze für das Hörverständnis (review/exam.ts). Schon Gespeichertes geht vor. Neu übersetzt wird mit
   * markiertem Wort, also genau das, was die Lernkarte später ohnehin braucht. Ohne DeepL gibt es nur Gespeichertes.
   */
  function sentences(deepl: DeeplClient | null, userId: number, native: NativeLanguage, from: LearningLanguage): SentenceSource {
    const languages = { from, to: translationLanguage(native, from) };
    const savedLines = () =>
      db
        .select({ subtitleId: subtitles.id, text: subtitles.text, translation: lineTranslations.translation })
        .from(lineTranslations)
        .innerJoin(subtitles, eq(lineTranslations.subtitleId, subtitles.id))
        .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
        .innerJoin(media, eq(mediaUnits.mediaId, media.id));
    const usable = (rows: { subtitleId: number; text: string; translation: string }[]) =>
      rows.flatMap(({ subtitleId, text, translation }) => {
        const sentence = sentenceFrom(translation, text, languages);
        return sentence ? [{ subtitleId, text: oneLine(text, from), sentence }] : [];
      });

    return {
      async saved(subtitleIds) {
        if (!subtitleIds.length) return new Map();
        const rows = await savedLines()
          .where(and(inArray(lineTranslations.subtitleId, subtitleIds), eq(lineTranslations.language, languages.to), isWholeLine))
          .orderBy(asc(lineTranslations.surface))
          .all();
        return new Map(usable(rows).map(({ subtitleId, sentence }) => [subtitleId, sentence]));
      },

      async translate({ subtitleId, text, positionStart, positionEnd }) {
        if (!deepl) return null;
        const job = line(deepl, subtitleId, { start: positionStart, end: positionEnd }, native)
          .then((result) => result && sentenceFrom(result.sentence, text, languages))
          // Kontingent aufgebraucht oder DeepL nicht erreichbar: Dann gibt es eine andere Aufgabe
          .catch((error: unknown) => {
            if (error instanceof DeeplError) return null;
            throw error;
          });
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<null>((resolve) => (timer = setTimeout(resolve, SENTENCE_TIMEOUT_MS, null)));
        return await Promise.race([job, timeout]).finally(() => clearTimeout(timer));
      },

      async others(limit): Promise<SentencePair[]> {
        const rows = await savedLines()
          .where(and(eq(lineTranslations.language, languages.to), eq(media.language, from), isWholeLine, isVisible(userId)))
          .orderBy(sql`random()`)
          .limit(limit)
          .all();
        return usable(rows);
      },
    };
  }

  return { line, meanings, word, checkMany, sentences };
}

export type LineTranslator = ReturnType<typeof createLineTranslator>;
