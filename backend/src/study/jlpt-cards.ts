import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, type LearningMode } from "../db/schema.js";
import { inLearningLanguage, isVisible } from "../users/access.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { lemmaIsLearnable } from "../vocabulary/learnable.js";

/** 5 = N5 … 1 = N1, bei Englisch 6 = A1 … 1 = C2 */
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

/** Welche Form für ein Wort gelernt wird: mit Video vor ohne, vorkommende vor anderen, die Grundform vor gebeugten, dann die häufigste. */
export const better = (a: FormChoice, b: FormChoice) =>
  b.hasVideo - a.hasVideo || Math.sign(b.count) - Math.sign(a.count) || b.isBase - a.isBase || b.count - a.count || a.id - b.id;

/**
 * Karten des Stufen-Modus (JLPT bzw. CEFR), in der Lernsprache: alle Wörter der Stufe, die in irgendeiner Folge vorkommen, die der Nutzer sehen darf, auch ohne dass
 * man die Serie lernt. Beim Lernen nach Formen kommt je Wort nur eine Form neu dazu, denn die Listen kennen nur
 * Grundformen. Begonnene Karten gehören immer dazu; bekannte und ignorierte Wörter nicht.
 *
 * Neue Wörter bekommen einen Eintrag mit Status "new". In den allgemeinen Trainer kommen sie erst mit der ersten Antwort.
 */
export const jlptCards = (db: Db, userId: number, mode: LearningMode, level: JlptChoice): Promise<number[]> =>
  wordCards(
    db,
    userId,
    mode,
    sql`l.id IN (SELECT lemma_id FROM lemma_jlpt WHERE ${level === "all" ? sql`level IS NOT NULL` : sql`level = ${level}`})
      AND ${inLearningLanguage(userId, sql`l.id`)}
      AND l.pos NOT IN (${sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `)})`,
  );

/** Karten einer Vokabelliste des Nutzers, nach denselben Regeln. Die Wörter müssen in keiner Folge vorkommen. */
export const listCards = (db: Db, userId: number, mode: LearningMode, listId: number): Promise<number[]> =>
  wordCards(
    db,
    userId,
    mode,
    sql`l.id IN (
      SELECT lw.lemma_id FROM vocabulary_list_words lw JOIN vocabulary_lists vl ON vl.id = lw.list_id
      WHERE vl.id = ${listId} AND vl.user_id = ${userId}
    )`,
    { unused: true },
  );

/** Karten aller Wörter (lemmas als l), auf die `filter` zutrifft. Mit `unused` auch solche ohne Fundstelle. */
async function wordCards(db: Db, userId: number, mode: LearningMode, filter: SQL, { unused = false } = {}): Promise<number[]> {
  // Die Suche nach einer Stelle hört beim ersten Treffer auf. Alle zu prüfen dauert bei häufigen Wörtern Sekunden,
  // deshalb zählt `count` auch Stellen, die der Nutzer nicht sehen darf. Es entscheidet nur zwischen Formen eines Wortes.
  const visiblePlace = (condition: SQL) => sql`EXISTS (
    SELECT 1 FROM occurrences o
    JOIN subtitles s ON s.id = o.subtitle_id
    JOIN media_units mu ON mu.id = s.media_unit_id
    WHERE o.form_id = wf.id AND ${condition} AND ${isVisible(userId, sql`mu.media_id`)}
  )`;
  const forms = (
    await db.rows<Form & { isVisible: number }>(sql`
      SELECT wf.id, wf.lemma_id AS "lemmaId",
        (SELECT count(*) FROM occurrences o WHERE o.form_id = wf.id) AS count,
        CASE WHEN wf.surface = l.base_form THEN 1 ELSE 0 END AS "isBase",
        CASE WHEN ${visiblePlace(sql`1 = 1`)} THEN 1 ELSE 0 END AS "isVisible",
        CASE WHEN EXISTS (SELECT 1 FROM media_units WHERE jellyfin_item_id IS NOT NULL)
          AND ${visiblePlace(sql`mu.jellyfin_item_id IS NOT NULL`)} THEN 1 ELSE 0 END AS "hasVideo"
      FROM lemmas l
      JOIN word_forms wf ON wf.lemma_id = l.id
      WHERE ${filter} AND ${lemmaIsLearnable(sql`l.id`, userId)}
    `)
  )
    .filter((form) => unused || form.isVisible)
    .map((form) => (form.isVisible ? form : { ...form, count: 0 }));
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
