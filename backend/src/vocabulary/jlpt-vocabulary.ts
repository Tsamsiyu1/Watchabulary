import { and, eq, inArray, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmas, mediaUnits, occurrences, subtitles, wordForms, type LearningMode } from "../db/schema.js";
import { formatGrammar } from "../lib/japanese/grammar.js";
import { better } from "../study/jlpt-cards.js";
import { isStudied } from "../study/studied.js";
import { isVisible } from "../users/access.js";
import { getLearningLanguage, getNativeLanguage } from "../users/settings.js";
import { addMeanings, type EpisodeVocabularyItem } from "./episode-vocabulary.js";
import { jlptLevelsFor } from "./jlpt.js";
import { stageOf, type Stage } from "./learnable.js";

export type JlptVocabularyItem = Omit<EpisodeVocabularyItem, "firstStartTime" | "firstSubtitleId"> & {
  lemmaId: number;
  /** Mindestens eine Stelle lässt sich als Video abspielen, aus einer Folge, die der Nutzer lernt */
  hasScene: boolean;
};

/** Welche Form für das Wort steht: die am weitesten gelernte, wie in der JLPT-Übersicht */
const RANK: Record<Stage, number> = { learned: 4, learning: 3, planned: 2, ignored: 1, new: 0 };

/**
 * Alle Wörter einer Stufe (JLPT bzw. CEFR), die in den importierten Medien vorkommen, häufige zuerst. Diese Listen kennen nur
 * Grundformen: Auch beim Lernen nach Formen steht jedes Wort einmal da, der Lernstand gilt dann für eine seiner Formen.
 */
export async function getJlptVocabulary(db: Db, userId: number, mode: LearningMode, level: number): Promise<JlptVocabularyItem[]> {
  const items = await describeWords(
    db,
    userId,
    mode,
    and(eq(lemmas.removed, false), eq(lemmas.language, await getLearningLanguage(db, userId)), inArray(lemmas.id, sql`(SELECT lemma_id FROM lemma_jlpt WHERE level = ${level})`))!,
  );
  return items.filter((item) => item.occurrenceCount > 0).sort((a, b) => b.occurrenceCount - a.occurrenceCount || a.lemmaId - b.lemmaId);
}

/** Alle Wörter (Grundformen), auf die `where` zutrifft, mit Lernstand und Zahl der Fundstellen, die der Nutzer sehen darf, auch solche ohne. */
export async function describeWords(db: Db, userId: number, mode: LearningMode, where: SQL): Promise<JlptVocabularyItem[]> {
  const forms = await db
    .select({
      id: wordForms.id,
      surface: wordForms.surface,
      grammar: wordForms.grammar,
      lemmaId: lemmas.id,
      baseForm: lemmas.baseForm,
      reading: lemmas.reading,
      pos: lemmas.pos,
      count: sql<number>`count(CASE WHEN ${isVisible(userId)} THEN 1 END)`.mapWith(Number),
      isBase: sql<number>`CASE WHEN ${wordForms.surface} = ${lemmas.baseForm} THEN 1 ELSE 0 END`,
      hasVideo: sql<number>`max(CASE WHEN ${mediaUnits.jellyfinItemId} IS NOT NULL AND ${isStudied(userId)} AND ${isVisible(userId)} THEN 1 ELSE 0 END)`,
    })
    .from(lemmas)
    .innerJoin(wordForms, eq(wordForms.lemmaId, lemmas.id))
    .leftJoin(occurrences, eq(occurrences.formId, wordForms.id))
    .leftJoin(subtitles, eq(occurrences.subtitleId, subtitles.id))
    .leftJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .where(where)
    .groupBy(wordForms.id, lemmas.id)
    .all();

  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const progress = new Map(
    (
      await db
        .select({ target, status: learningProgress.status, stage: stageOf(learningProgress.status, learningProgress.card) })
        .from(learningProgress)
        .where(and(eq(learningProgress.userId, userId), sql`${target} IS NOT NULL`))
        .all()
    ).map((row) => [row.target, row]),
  );

  const words = new Map<number, typeof forms>();
  for (const form of forms) words.set(form.lemmaId, [...(words.get(form.lemmaId) ?? []), form]);

  const levels = await jlptLevelsFor(db, [...words.keys()]);
  const items = [...words.values()].map((group) => {
    const rank = (id: number) => RANK[progress.get(id)?.stage ?? "new"];
    group.sort((a, b) => (mode === "form" ? rank(b.id) - rank(a.id) : 0) || better(a, b));
    const [form] = group;
    const id = mode === "form" ? form.id : form.lemmaId;
    return {
      kind: mode,
      id,
      lemmaId: form.lemmaId,
      text: mode === "form" ? form.surface : form.baseForm,
      baseForm: form.baseForm,
      reading: form.reading,
      pos: form.pos,
      grammar: mode === "form" && form.grammar.length ? formatGrammar(form.grammar) : null,
      tags: form.grammar,
      meanings: [] as string[],
      baseMeanings: [] as string[],
      forms: group.filter((f) => f.count > 0).map((f) => f.surface),
      occurrenceCount: group.reduce((sum, f) => sum + f.count, 0),
      hasScene: group.some((f) => f.hasVideo === 1),
      status: progress.get(id)?.status ?? "new",
      stage: progress.get(id)?.stage ?? ("new" as Stage),
      jlpt: levels.get(form.lemmaId) ?? null,
    };
  });
  await addMeanings(db, mode, items, await getNativeLanguage(db, userId));
  return items.map(({ tags: _tags, ...item }) => item);
}
