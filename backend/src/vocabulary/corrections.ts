import { and, asc, count, eq, inArray, ne } from "drizzle-orm";

import type { Db } from "../db/index.js";
import {
  learningProgress,
  lemmaMeanings,
  lemmas,
  media,
  mediaUnits,
  occurrences,
  reviewLogs,
  subtitles,
  vocabularyListWords,
  wordCorrections,
  wordForms,
  wordReports,
} from "../db/schema.js";
import { chunks, insertLemma } from "../import/import-subtitles.js";
import { pickMeanings, type NativeLanguage } from "../languages.js";
import type { LanguageTools } from "../lib/language-tools.js";
import { sourceLabel } from "../review/review.js";
import { grammarOf, replaceWord } from "./apply-corrections.js";
import { saveMeanings } from "./words.js";

/**
 * Falsch erkannte Wörter berichtigen: Aus ちう in „あちっ“ wird あちっ. Die Fundstellen wandern zum richtigen Wort,
 * das es schon geben kann. Admins sehen vorher, welche Stellen das betrifft, und können einzelne auslassen.
 */
export class CorrectionError extends Error {}

/** Wortarten, die ein Admin vergeben kann */
export const correctablePos = ["NOUN", "VERB", "ADJ", "ADV", "PRON", "DET", "INTJ", "CONJ", "PREP", "NUM", "PREFIX", "SUFFIX"] as const;

/** So viele Stellen zeigt die Vorschau je Gruppe höchstens */
export const PREVIEW_PLACES = 100;

export interface CorrectionPlace {
  occurrenceId: number;
  text: string;
  /** Wo das falsche Wort jetzt steht */
  positionStart: number;
  positionEnd: number;
  source: string;
}

interface Place extends CorrectionPlace {
  subtitleId: number;
  formId: number;
}

/** Zeichen, die vor bzw. hinter dem erkannten Wort dazukommen, negativ = wegfallen */
interface Change {
  before: number;
  after: number;
}

async function placesOf(db: Db, lemmaId: number): Promise<Place[]> {
  const rows = await db
    .select({
      occurrenceId: occurrences.id,
      subtitleId: subtitles.id,
      formId: occurrences.formId,
      text: subtitles.text,
      positionStart: occurrences.positionStart,
      positionEnd: occurrences.positionEnd,
      title: media.title,
      unitType: mediaUnits.type,
      unitTitle: mediaUnits.title,
      season: mediaUnits.season,
      number: mediaUnits.number,
    })
    .from(occurrences)
    .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
    .innerJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(eq(wordForms.lemmaId, lemmaId))
    .orderBy(asc(occurrences.id))
    .all();
  return rows.map(({ title, unitType, unitTitle, season, number, ...place }) => ({ ...place, source: sourceLabel(title, { unitType, unitTitle, season, number }) }));
}

/** Das Wort an dieser Stelle nach der Änderung, null wenn sie dort nicht möglich ist */
function changed(place: Place, { before, after }: Change): { start: number; end: number; surface: string } | null {
  const start = place.positionStart - before;
  const end = place.positionEnd + after;
  if (start < 0 || end > place.text.length || start >= place.positionEnd || end <= place.positionStart || start >= end) return null;
  const surface = place.text.slice(start, end);
  return surface.trim() === surface ? { start, end, surface } : null;
}

/** Teilt die Stellen: wo die Änderung dasselbe Wort ergibt wie bei `occurrenceId`, und alle anderen. */
function split(places: Place[], occurrenceId: number | undefined, change: Change) {
  const from = occurrenceId === undefined ? places[0] : places.find((place) => place.occurrenceId === occurrenceId);
  const result = from && changed(from, change);
  if (!result) throw new CorrectionError("This place has changed in the meantime. Please reload the page.");
  const any = change.before === 0 && change.after === 0;
  const isMatch = (place: Place) => any || changed(place, change)?.surface === result.surface;
  return { from, surface: result.surface, matching: places.filter(isMatch), other: places.filter((place) => !isMatch(place)) };
}

const shown = (places: Place[]) => ({
  total: places.length,
  places: places.slice(0, PREVIEW_PLACES).map(({ subtitleId: _, formId: __, ...place }): CorrectionPlace => place),
});

export interface CorrectionInput extends Change {
  /** Die Stelle, von der die Änderung ausgeht. Ohne Angabe die erste. */
  occurrenceId?: number;
  baseForm: string;
}

/** Was eine Korrektur bewirken würde, und was über das richtige Wort schon bekannt ist */
export async function previewCorrection(db: Db, { tokenizer, dictionary }: LanguageTools, lemmaId: number, input: CorrectionInput, native: NativeLanguage) {
  const { from, surface, matching, other } = split(await placesOf(db, lemmaId), input.occurrenceId, input);
  const { baseForm } = input;

  const words = await db.select().from(lemmas).where(and(eq(lemmas.language, tokenizer.language), eq(lemmas.baseForm, baseForm))).all();
  const existing = [];
  for (const { id, pos, reading, removed } of words) {
    const meanings = await db.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).orderBy(lemmaMeanings.position).all();
    const found = await db
      .select({ n: count() })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .where(eq(wordForms.lemmaId, id))
      .get();
    existing.push({ id, pos, reading, removed, meanings: pickMeanings(meanings, native), occurrenceCount: found?.n ?? 0 });
  }

  const current = await db.select({ pos: lemmas.pos }).from(lemmas).where(eq(lemmas.id, lemmaId)).get();
  const { units } = tokenizer.tokenize(baseForm);
  const unit = units.length === 1 && units[0].surface === baseForm && units[0].baseForm === baseForm ? units[0] : null;
  const entry = (await dictionary?.lookup(baseForm, unit?.pos ?? current!.pos, unit ?? undefined)) ?? null;
  const pos = unit?.pos ?? entry?.pos ?? null;
  return {
    occurrenceId: from.occurrenceId,
    surface,
    matching: shown(matching),
    other: shown(other),
    existing,
    suggestion: {
      pos: correctablePos.find((known) => known === pos) ?? null,
      reading: unit?.reading ?? entry?.reading ?? null,
      meanings: pickMeanings((entry?.meanings ?? []).map(({ language, text }) => ({ language, meaning: text })), native),
    },
  };
}

export interface Correction extends CorrectionInput {
  pos: string;
  reading: string | null;
  meanings: string[];
  /** Stellen, an denen das Wort bleibt, wie es ist */
  skip: number[];
  /** Statt `skip`: nur diese Stellen. Für Wörter mit mehr Stellen, als die Vorschau zeigt. */
  only?: number[];
  /** Auch bei späteren Importen anwenden. Gilt nicht, wenn Stellen ausgelassen wurden: Dann ist es nicht eindeutig. */
  remember: boolean;
}

/** Ändert das Wort an allen passenden Stellen. Gibt null zurück, wenn es das Wort nicht gibt. */
export async function correctWord(db: Db, tools: LanguageTools, lemmaId: number, input: Correction, native: NativeLanguage) {
  const { tokenizer, dictionary } = tools;
  const { language } = tokenizer;
  const { before, after, baseForm, pos } = input;

  /** Findet das Wort oder legt es mit dem Eintrag aus dem Wörterbuch an. */
  const lemmaFor = async (tx: Db, word: { baseForm: string; pos: string; reading: string | null; dictionaryForm: string | null }) => {
    const find = () =>
      tx
        .select()
        .from(lemmas)
        .where(and(eq(lemmas.language, language), eq(lemmas.baseForm, word.baseForm), eq(lemmas.pos, word.pos)))
        .get();
    const found = await find();
    if (found) return found;
    const entry = (await dictionary?.lookup(word.baseForm, word.pos, word)) ?? null;
    await insertLemma(tx, { ...word, language, reading: word.reading ?? entry?.reading ?? null }, entry);
    return (await find())!;
  };
  const formFor = async (tx: Db, id: number, surface: string, grammar: () => string[]) => {
    const find = () => tx.select({ id: wordForms.id }).from(wordForms).where(and(eq(wordForms.lemmaId, id), eq(wordForms.surface, surface))).get();
    const found = await find();
    if (found) return found.id;
    await tx.insert(wordForms).values({ lemmaId: id, surface, grammar: grammar() }).run();
    return (await find())!.id;
  };

  return await db.transaction(async (tx) => {
    const wrong = await tx.select().from(lemmas).where(and(eq(lemmas.id, lemmaId), eq(lemmas.language, language))).get();
    if (!wrong) return null;
    const { surface, matching } = split(await placesOf(tx, lemmaId), input.occurrenceId, input);
    const skip = new Set(input.skip);
    const only = input.only && new Set(input.only);
    const places = matching.filter((place) => (only ? only.has(place.occurrenceId) : !skip.has(place.occurrenceId)));
    if (!places.length) throw new CorrectionError("Select at least one place.");

    const target = await lemmaFor(tx, { baseForm, pos, reading: input.reading?.trim() || null, dictionaryForm: null });
    if (target.removed) await tx.update(lemmas).set({ removed: false }).where(eq(lemmas.id, target.id)).run();
    await saveMeanings(tx, target.id, input, native);

    const touched = new Set([target.id]);
    /** Neue Form je alter Form, für den Lernstand */
    const moves = new Map<number, number>();
    let moved = 0;
    if (before === 0 && after === 0) {
      for (const formId of new Set(places.map((place) => place.formId))) {
        const form = (await tx.select().from(wordForms).where(eq(wordForms.id, formId)).get())!;
        const next = await formFor(tx, target.id, form.surface, () => form.grammar);
        if (next === formId) continue;
        moves.set(formId, next);
        const ids = places.filter((place) => place.formId === formId).map((place) => place.occurrenceId);
        for (const batch of chunks(ids)) await tx.update(occurrences).set({ formId: next }).where(inArray(occurrences.id, batch)).run();
        moved += ids.length;
      }
    } else {
      const next = await formFor(tx, target.id, surface, () => grammarOf(tokenizer, surface, baseForm));
      for (const place of places) {
        const line = await tx
          .select({ id: occurrences.id, start: occurrences.positionStart, end: occurrences.positionEnd })
          .from(occurrences)
          .where(eq(occurrences.subtitleId, place.subtitleId))
          .all();
        const current = line.find((entry) => entry.id === place.occurrenceId);
        // Von der vorigen Stelle im selben Satz schon überdeckt
        if (!current) continue;
        const span = changed(place, input)!;
        const { replaced, rest } = replaceWord(tokenizer, place.text, line, current, span);
        await tx.delete(occurrences).where(inArray(occurrences.id, replaced.map((entry) => entry.id))).run();
        await tx.insert(occurrences).values({ formId: next, subtitleId: place.subtitleId, positionStart: span.start, positionEnd: span.end }).run();
        for (const unit of rest) {
          const lemma = await lemmaFor(tx, { baseForm: unit.baseForm, pos: unit.pos, reading: unit.reading, dictionaryForm: unit.dictionaryForm });
          touched.add(lemma.id);
          const formId = await formFor(tx, lemma.id, unit.surface, () => unit.grammar);
          await tx.insert(occurrences).values({ formId, subtitleId: place.subtitleId, positionStart: unit.start, positionEnd: unit.end }).run();
        }
        if (next !== place.formId) moves.set(place.formId, next);
        moved++;
      }
    }

    // Kommt das falsche Wort nirgends mehr vor, geht der Lernstand auf das richtige über
    for (const [from, to] of moves) {
      if (!(await tx.select({ id: occurrences.id }).from(occurrences).where(eq(occurrences.formId, from)).limit(1).get())) {
        await moveProgress(tx, "formId", from, to);
      }
    }
    const left = await tx
      .select({ subtitleId: occurrences.subtitleId, start: occurrences.positionStart })
      .from(occurrences)
      .innerJoin(wordForms, eq(occurrences.formId, wordForms.id))
      .where(eq(wordForms.lemmaId, lemmaId))
      .all();
    if (!left.length) {
      await moveProgress(tx, "lemmaId", lemmaId, target.id);
      await moveListWords(tx, lemmaId, target.id);
    }

    // Meldungen zu den geänderten Stellen sind erledigt
    const remaining = new Set(target.id === lemmaId ? [] : left.map((place) => `${place.subtitleId}:${place.start}`));
    for (const report of await tx.select().from(wordReports).where(eq(wordReports.lemmaId, lemmaId)).all()) {
      if (report.subtitleId === null || !remaining.has(`${report.subtitleId}:${report.positionStart}`)) {
        await tx.delete(wordReports).where(eq(wordReports.id, report.id)).run();
      }
    }

    if (input.remember && places.length === matching.length) {
      await remember(tx, lemmaId, target.id, { before, after, surface: before === 0 && after === 0 ? "" : surface });
    }
    return { moved, targetId: target.id, touched: [...touched] };
  });
}

async function remember(tx: Db, from: number, to: number, rule: Change & { surface: string }) {
  const whole = rule.surface === "";
  if (whole && from === to) return;
  if (whole) {
    // Wer A zu B und danach B zu C macht, meint A zu C. Zurück zu A hebt die erste Korrektur auf.
    await tx.update(wordCorrections).set({ toLemmaId: to }).where(and(eq(wordCorrections.toLemmaId, from), ne(wordCorrections.fromLemmaId, to))).run();
    await tx.delete(wordCorrections).where(and(eq(wordCorrections.fromLemmaId, to), eq(wordCorrections.toLemmaId, from), eq(wordCorrections.surface, ""))).run();
  }
  const { before, after, surface } = rule;
  await tx
    .delete(wordCorrections)
    .where(and(eq(wordCorrections.fromLemmaId, from), eq(wordCorrections.before, before), eq(wordCorrections.after, after), eq(wordCorrections.surface, surface)))
    .run();
  await tx.insert(wordCorrections).values({ fromLemmaId: from, toLemmaId: to, before, after, surface }).run();
}

/** Hängt den Lernstand aller Nutzer um. Wer beide Wörter lernt, behält den neueren Stand und alle Bewertungen. */
async function moveProgress(tx: Db, column: "formId" | "lemmaId", from: number, to: number) {
  if (from === to) return;
  const rows = await tx.select().from(learningProgress).where(inArray(learningProgress[column], [from, to])).all();
  for (const old of rows.filter((row) => row[column] === from)) {
    // Ignoriert wurde das falsche Wort, das richtige soll nicht mit verschwinden
    if (old.status === "ignored") continue;
    const own = rows.find((row) => row[column] === to && row.userId === old.userId);
    if (!own) {
      await tx.update(learningProgress).set({ [column]: to }).where(eq(learningProgress.id, old.id)).run();
      continue;
    }
    if ((old.lastSeenAt?.getTime() ?? 0) > (own.lastSeenAt?.getTime() ?? 0)) {
      const { status, correctCount, wrongCount, lastSeenAt, nextReviewAt, addedAt, card, examPassedAt } = old;
      await tx
        .update(learningProgress)
        .set({ status, correctCount, wrongCount, lastSeenAt, nextReviewAt, addedAt, card, examPassedAt })
        .where(eq(learningProgress.id, own.id))
        .run();
    }
    await tx.update(reviewLogs).set({ progressId: own.id }).where(eq(reviewLogs.progressId, old.id)).run();
    await tx.delete(learningProgress).where(eq(learningProgress.id, old.id)).run();
  }
}

/** In Vokabellisten steht danach das richtige Wort, außer es ist dort schon. */
async function moveListWords(tx: Db, from: number, to: number) {
  if (from === to) return;
  const taken = (await tx.select({ listId: vocabularyListWords.listId }).from(vocabularyListWords).where(eq(vocabularyListWords.lemmaId, to)).all()).map((row) => row.listId);
  for (const { id, listId } of await tx.select().from(vocabularyListWords).where(eq(vocabularyListWords.lemmaId, from)).all()) {
    if (!taken.includes(listId)) await tx.update(vocabularyListWords).set({ lemmaId: to }).where(eq(vocabularyListWords.id, id)).run();
  }
}
