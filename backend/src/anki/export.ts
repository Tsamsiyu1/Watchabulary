import { and, asc, eq, isNotNull, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmaMeanings, lemmas, wordForms, type LearningMode } from "../db/schema.js";
import { pickMeanings } from "../languages.js";
import type { FuriganaPart, TextAnalyzer } from "../lib/analyzer.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { sourceLabel, type SourceUnit } from "../review/review.js";
import { isVisible } from "../users/access.js";
import { getNativeLanguage } from "../users/settings.js";
import { isEnglish } from "../vocabulary/episode-vocabulary.js";
import { formMeanings } from "../vocabulary/form-meaning.js";
import { levelName } from "../vocabulary/jlpt.js";
import { targetIsLearnable } from "../vocabulary/learnable.js";
import { ankiText, escapeHtml } from "./furigana.js";
import { buildAnkiPackage, type AnkiNote } from "./package.js";

export const ankiWords = ["all", "started"] as const;
/** "all": alles im Trainer, "started": nur schon abgefragte Wörter */
export type AnkiWords = (typeof ankiWords)[number];

export interface AnkiExportOptions {
  mode: LearningMode;
  words: AnkiWords;
  /** Beginn des heutigen Lerntags beim Nutzer */
  dayStart: Date;
  now?: Date;
  /** Beispielsätze mit Video vorziehen, für Ton und Bild */
  preferVideo?: boolean;
}

/** Stelle im Video, an der der Beispielsatz gesprochen wird */
export interface ExampleScene {
  subtitleId: number;
  itemId: string;
  mediaSourceId: string | null;
  startTime: number;
  endTime: number;
}

export type ExportedNote = AnkiNote & { scene: ExampleScene | null };

const DAY_MS = 86_400_000;

/** Karten des Trainers in der Sprache von `tokenizer` als Anki-Stapel (.apkg), null wenn keine da sind. */
export async function exportToAnki(db: Db, tokenizer: TextAnalyzer, userId: number, options: AnkiExportOptions): Promise<Buffer | null> {
  const notes = await ankiNotes(db, tokenizer, userId, options);
  return notes.length ? buildAnkiPackage(notes, { ...options, language: tokenizer.language }) : null;
}

export async function ankiNotes(db: Db, tokenizer: TextAnalyzer, userId: number, { mode, words, dayStart, preferVideo = false }: AnkiExportOptions): Promise<ExportedNote[]> {
  const { language } = tokenizer;
  const native = await getNativeLanguage(db, userId);
  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const rows = await db
    .select({ progress: learningProgress, lemma: lemmas, form: wordForms })
    .from(learningProgress)
    .leftJoin(wordForms, eq(wordForms.id, learningProgress.formId))
    .innerJoin(lemmas, sql`${lemmas.id} = coalesce(${learningProgress.lemmaId}, ${wordForms.lemmaId})`)
    .where(
      and(
        eq(learningProgress.userId, userId),
        eq(learningProgress.status, "learning"),
        eq(lemmas.language, language),
        isNotNull(target),
        targetIsLearnable(mode, target),
        words === "started" ? isNotNull(learningProgress.card) : undefined,
      ),
    )
    .orderBy(asc(learningProgress.addedAt), asc(learningProgress.id))
    .all();
  if (rows.length === 0) return [];

  const examples = await firstExamples(db, userId, mode, preferVideo);
  const levels = new Map(
    (await db.rows<{ id: number; level: number }>(sql`SELECT lemma_id AS id, level FROM lemma_jlpt WHERE level IS NOT NULL`)).map((row) => [row.id, row.level]),
  );
  const meanings = new Map<number, { language: string; meaning: string }[]>();
  for (const { lemmaId, ...row } of await db
    .select({ lemmaId: lemmaMeanings.lemmaId, language: lemmaMeanings.language, meaning: lemmaMeanings.meaning })
    .from(lemmaMeanings)
    .innerJoin(lemmas, eq(lemmaMeanings.lemmaId, lemmas.id))
    .where(eq(lemmas.language, language))
    .orderBy(asc(lemmaMeanings.position))
    .all()) {
    const list = meanings.get(lemmaId);
    if (list) list.push(row);
    else meanings.set(lemmaId, [row]);
  }

  const notes: ExportedNote[] = [];
  for (const [index, { progress, lemma, form }] of rows.entries()) {
    // Bei tausenden Sätzen zwischendurch andere Anfragen bedienen
    if (index % 100 === 99) await new Promise<void>((resolve) => setImmediate(resolve));

    const word = form?.surface ?? lemma.baseForm;
    const example = examples.get(form?.id ?? lemma.id);
    const sentence = example && tokenizer.furigana(example.text);
    const bold = example && { start: example.start, end: example.end };
    const all = meanings.get(lemma.id) ?? [];
    const base = pickMeanings(all, native);
    // Die Regeln beugen nur englische Übersetzungen japanischer Formen
    const inflected = form && language === "ja" && isEnglish(all, native);
    const level = levels.get(lemma.id);
    const baseForm = ankiText(lemma.baseForm, { furigana: readingOf(lemma.baseForm, lemma.reading) });
    notes.push({
      // Japanisch ohne Sprache, so hießen die Notizen schon vor der zweiten Lernsprache
      key: ["watchabulary", ...(language === "ja" ? [] : [language]), mode, lemma.pos, lemma.baseForm, form?.surface ?? ""].join("\u0000"),
      fields: {
        Word: escapeHtml(word),
        Reading: form
          ? // Im Satz ist die Lesung sicherer als beim Wort allein
            ankiText(word, { furigana: sentence && bold ? within(sentence, bold) : tokenizer.furigana(word) })
          : baseForm,
        Meaning: (inflected ? formMeanings({ surface: word, baseForm: lemma.baseForm, pos: lemma.pos, grammar: form.grammar }, base) : base).map(escapeHtml).join("<br>"),
        "Base form": word === lemma.baseForm ? "" : baseForm,
        Grammar: form?.grammar.length ? escapeHtml(formatGrammar(form.grammar)) : "",
        Sentence: example ? ankiText(example.text, { bold }) : "",
        "Sentence furigana": example ? ankiText(example.text, { bold, furigana: sentence }) : "",
        Source: example ? escapeHtml(example.source) : "",
        Level: level ? levelName(language, level) : "",
        Audio: "",
        Image: "",
      },
      tags: ["watchabulary", ...(level ? [`${language === "en" ? "cefr" : "jlpt"}-${levelName(language, level).toLowerCase()}`] : [])],
      schedule: scheduleOf(progress.card, dayStart),
      scene: example?.scene ?? null,
    });
  }
  return notes;
}

const readingOf = (text: string, reading: string | null): FuriganaPart[] =>
  reading && reading !== text ? [{ start: 0, end: text.length, reading }] : [];

/** Lesungen nur für den Ausschnitt */
const within = (parts: FuriganaPart[], { start, end }: { start: number; end: number }) =>
  parts.filter((part) => part.start >= start && part.end <= end).map((part) => ({ ...part, start: part.start - start, end: part.end - start }));

/** Karten in den ersten Lernschritten beginnen in Anki neu, alle anderen behalten Abstand und Fälligkeit. */
function scheduleOf(card: Record<string, unknown> | null, dayStart: Date): AnkiNote["schedule"] {
  const state = Number(card?.state ?? 0);
  if (!card || state < 2) return null;
  return {
    due: Math.floor((new Date(String(card.dueAt)).getTime() - dayStart.getTime()) / DAY_MS),
    interval: Math.max(1, Math.round(Number(card.scheduledDays))),
    reps: Number(card.reps),
    lapses: Number(card.lapses),
  };
}

interface Example {
  text: string;
  start: number;
  end: number;
  source: string;
  scene: ExampleScene | null;
}

/** Je Wort im Trainer ein Satz: aus der frühesten Folge, darin der kürzeste. Nur aus Titeln, die das Konto sehen darf. */
async function firstExamples(db: Db, userId: number, mode: LearningMode, preferVideo: boolean): Promise<Map<number, Example>> {
  const word = mode === "form" ? sql`wf.id` : sql`wf.lemma_id`;
  const target = mode === "form" ? sql`form_id` : sql`lemma_id`;
  const rows = await db.rows<
    Omit<Example, "source" | "scene"> & SourceUnit & Omit<ExampleScene, "itemId"> & { itemId: string | null; id: number; title: string }
  >(sql`
    SELECT id, text, position_start AS start, position_end AS "end", title, "unitType", "unitTitle", season, number,
      "subtitleId", "itemId", "mediaSourceId", "startTime", "endTime" FROM (
      SELECT ${word} AS id, s.text, o.position_start, o.position_end, m.title, mu.type AS "unitType", mu.title AS "unitTitle", mu.season, mu.number,
        s.id AS "subtitleId", mu.jellyfin_item_id AS "itemId", mu.jellyfin_media_source_id AS "mediaSourceId", s.start_time AS "startTime", s.end_time AS "endTime",
        row_number() OVER (
          PARTITION BY ${word}
          ORDER BY ${preferVideo ? sql`CASE WHEN mu.jellyfin_item_id IS NULL THEN 1 ELSE 0 END, ` : sql``}mu.media_id, coalesce(nullif(mu.season, 0), 9000), coalesce(mu.number, 0), length(s.text), o.id
        ) AS place
      FROM occurrences o
      JOIN word_forms wf ON wf.id = o.form_id
      JOIN subtitles s ON s.id = o.subtitle_id
      JOIN media_units mu ON mu.id = s.media_unit_id
      JOIN media m ON m.id = mu.media_id
      WHERE ${word} IN (SELECT ${target} FROM learning_progress WHERE user_id = ${userId} AND status = 'learning' AND ${target} IS NOT NULL)
        AND ${isVisible(userId, sql`mu.media_id`)}
    ) places WHERE place = 1
  `);
  return new Map(
    rows.map(({ id, title, unitType, unitTitle, season, number, subtitleId, itemId, mediaSourceId, startTime, endTime, ...example }) => [
      id,
      {
        ...example,
        source: sourceLabel(title, { unitType, unitTitle, season, number }),
        scene: itemId ? { subtitleId, itemId, mediaSourceId, startTime, endTime } : null,
      },
    ]),
  );
}
