import { and, asc, desc, eq, gt, inArray, lt } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmas, lineTranslations, media, mediaUnits, occurrences, subtitles, wordForms } from "../db/schema.js";
import { translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import type { DeeplClient } from "./deepl.js";

/** So viele Zeilen davor und danach gehen als Kontext mit */
const LINES_BEFORE = 3;
const LINES_AFTER = 2;

export interface LineTranslation {
  /** Die ganze Untertitelzeile */
  sentence: string;
  /** Das Wort, wie es in dieser Zeile gemeint ist */
  word: string;
}

/** DeepL macht aus einem Wort gern einen Satz mit Punkt. */
const withoutDot = (translation: string) => translation.replace(/(?<!\.)\.$/, "");

/** Zeilenumbrüche im Untertitel sind nur Layout. Im Japanischen steht dort kein Leerzeichen. */
const oneLine = (text: string, language: LearningLanguage) => text.replace(/\s*\n\s*/g, language === "ja" ? "" : " ");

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

  async function context(line: { id: number; mediaUnitId: number; startTime: number }, language: LearningLanguage): Promise<{ before: string[]; after: string[] }> {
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

  /** `surface` leer = ganze Zeile */
  function translate(deepl: DeeplClient, subtitleId: number, surface: string, text: string, around: string[], languages: Languages): Promise<string> {
    const key = `${subtitleId}:${languages.to}:${surface}`;
    const running = pending.get(key);
    if (running) return running;
    const job = deepl
      .translate(text, around.join("\n"), languages)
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

  /** Schon gespeicherte Übersetzungen einer Zeile, je Wort darin ("" = ganze Zeile) */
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
    const sentence = oneLine(found.text, found.language);
    const surface = oneLine(found.text.slice(position.start, position.end), found.language);
    const saved = await savedFor(subtitleId, languages.to, ["", surface]);

    const { before, after } = await context(found, found.language);
    const [whole, word] = await Promise.all([
      saved.get("") ?? translate(deepl, subtitleId, "", sentence, [...before, ...after], languages),
      surface === sentence ? null : (saved.get(surface) ?? translate(deepl, subtitleId, surface, surface, [...before, sentence, ...after], languages)),
    ]);
    return { sentence: whole, word: withoutDot(word ?? whole) };
  }

  /**
   * Übersetzung einer Grundform und des Satzes ihres ersten Vorkommens, für Wörter ohne
   * Wörterbucheintrag. Denselben Satz zeigt die Wortliste der Server-Einstellungen. `null`, wenn es das Wort nicht gibt oder es nirgends vorkommt.
   */
  async function word(deepl: DeeplClient, lemmaId: number, native: NativeLanguage): Promise<LineTranslation | null> {
    const found = await db
      .select({
        id: subtitles.id,
        mediaUnitId: subtitles.mediaUnitId,
        startTime: subtitles.startTime,
        text: subtitles.text,
        baseForm: lemmas.baseForm,
        language: lemmas.language,
      })
      .from(lemmas)
      .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
      .innerJoin(occurrences, eq(occurrences.formId, wordForms.id))
      .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
      .where(eq(lemmas.id, lemmaId))
      .orderBy(asc(occurrences.id))
      .limit(1)
      .get();
    if (!found) return null;

    const { baseForm, language } = found;
    const languages = { from: language, to: translationLanguage(native, language) };
    const sentence = oneLine(found.text, language);
    const saved = await savedFor(found.id, languages.to, ["", baseForm]);
    const { before, after } = await context(found, language);
    const [whole, meaning] = await Promise.all([
      saved.get("") ?? translate(deepl, found.id, "", sentence, [...before, ...after], languages),
      baseForm === sentence ? null : (saved.get(baseForm) ?? translate(deepl, found.id, baseForm, baseForm, [...before, sentence, ...after], languages)),
    ]);
    return { sentence: whole, word: withoutDot(meaning ?? whole) };
  }

  return { line, word };
}

export type LineTranslator = ReturnType<typeof createLineTranslator>;
