import { and, eq, isNotNull, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, type LearningMode } from "../db/schema.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { lemmaIsLearnable } from "../vocabulary/learnable.js";

/** 5 = N5 … 1 = N1 */
export type JlptChoice = number | "all";

export interface FormChoice {
  id: number;
  isBase: number;
  hasVideo: number;
  count: number;
}
interface Form extends FormChoice {
  lemmaId: number;
}

/** Welche Form für ein Wort gelernt wird: mit Video vor ohne, die Grundform vor gebeugten, dann die häufigste. */
export const better = (a: FormChoice, b: FormChoice) => b.hasVideo - a.hasVideo || b.isBase - a.isBase || b.count - a.count || a.id - b.id;

/**
 * Karten des JLPT-Modus: alle Wörter der Stufe, die in irgendeiner importierten Folge vorkommen, auch ohne dass
 * man die Serie lernt. Beim Lernen nach Formen kommt je Wort nur eine Form neu dazu, denn JLPT-Listen kennen nur
 * Grundformen. Begonnene Karten gehören immer dazu; bekannte und ignorierte Wörter nicht.
 *
 * Neue Wörter bekommen einen Eintrag mit Status "new". In den allgemeinen Trainer kommen sie erst mit der ersten Antwort.
 */
export async function jlptCards(db: Db, userId: number, mode: LearningMode, level: JlptChoice): Promise<number[]> {
  const forms = await db.rows<Form>(sql`
    SELECT wf.id, wf.lemma_id AS "lemmaId", count(*) AS count,
      CASE WHEN wf.surface = l.base_form THEN 1 ELSE 0 END AS "isBase",
      max(CASE WHEN mu.jellyfin_item_id IS NOT NULL THEN 1 ELSE 0 END) AS "hasVideo"
    FROM occurrences o
    JOIN subtitles s ON s.id = o.subtitle_id
    JOIN media_units mu ON mu.id = s.media_unit_id
    JOIN word_forms wf ON wf.id = o.form_id
    JOIN lemmas l ON l.id = wf.lemma_id
    WHERE l.id IN (SELECT lemma_id FROM lemma_jlpt WHERE ${level === "all" ? sql`level IS NOT NULL` : sql`level = ${level}`})
      AND l.pos NOT IN (${sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `)})
      AND ${lemmaIsLearnable(sql`l.id`)}
    GROUP BY wf.id, wf.lemma_id, wf.surface, l.base_form
  `);
  const words = new Map<number, Form[]>();
  for (const form of forms) words.set(form.lemmaId, [...(words.get(form.lemmaId) ?? []), form]);

  const target = mode === "form" ? learningProgress.formId : learningProgress.lemmaId;
  const load = async () =>
    new Map(
      (
        await db
          .select({
            id: learningProgress.id,
            target,
            status: learningProgress.status,
            started: sql<number>`CASE WHEN ${learningProgress.card} IS NULL THEN 0 ELSE 1 END`,
          })
          .from(learningProgress)
          .where(and(eq(learningProgress.userId, userId), isNotNull(target)))
          .all()
      ).map((row) => [row.target!, row]),
    );
  let progress = await load();

  const ids: number[] = [];
  const fresh: number[] = [];
  for (const [lemmaId, group] of words) {
    const rows = (mode === "form" ? group.map((form) => form.id) : [lemmaId]).flatMap((id) => progress.get(id) ?? []);
    const started = rows.filter((row) => row.status === "learning" && row.started);
    ids.push(...started.map((row) => row.id));
    if (started.length || rows.some((row) => row.status === "known" || row.status === "ignored")) continue;
    fresh.push(mode === "form" ? group.sort(better)[0].id : lemmaId);
  }

  const missing = fresh.filter((id) => !progress.has(id));
  if (missing.length) {
    for (let i = 0; i < missing.length; i += 500) {
      await db
        .insert(learningProgress)
        .values(missing.slice(i, i + 500).map((id) => ({ userId, ...(mode === "form" ? { formId: id } : { lemmaId: id }), status: "new" })))
        .onConflictDoNothing()
        .run();
    }
    progress = await load();
  }
  return [...ids, ...fresh.flatMap((id) => progress.get(id)?.id ?? [])];
}
