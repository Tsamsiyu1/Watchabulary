import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, mediaUnits, wordForms } from "../db/schema.js";
import { MEANING_LANGUAGES, pickMeanings, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { dismissReports, reportsFor, type WordReport } from "./reports.js";
import { findPlaces, type ReviewExample } from "../review/review.js";
import { isStudied } from "../study/studied.js";
import { isVisible } from "../users/access.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { lemmaHasMeaning } from "./learnable.js";

/**
 * Wörterverwaltung für Admins: Lesung und Bedeutungen ändern, Wörter
 * entfernen und zurückholen. Es geht immer um Grundformen, die in den
 * importierten Untertiteln vorkommen (ohne Funktionswörter).
 */
export const wordFilters = ["attention", "all", "removed"] as const;
/** "attention": ohne Bedeutung und deshalb nicht lernbar, oder von einem Nutzer als falsch gemeldet */
export type WordFilter = (typeof wordFilters)[number];

export const WORDS_PER_PAGE = 50;

export interface AdminWord {
  id: number;
  baseForm: string;
  reading: string | null;
  pos: string;
  meanings: string[];
  removed: boolean;
  occurrenceCount: number;
  /** Mindestens eine Stelle lässt sich als Video abspielen */
  hasScene: boolean;
  /** Ein Satz, in dem das Wort vorkommt */
  example: { occurrenceId: number; text: string; positionStart: number; positionEnd: number } | null;
  reports: WordReport[];
}

export interface WordPage {
  words: AdminWord[];
  /** Treffer insgesamt (für die Suche) */
  total: number;
  /** Anzahl je Filter, unabhängig von der Suche */
  counts: Record<WordFilter, number>;
}

const isReported = sql`EXISTS (SELECT 1 FROM word_reports r WHERE r.lemma_id = l.id)`;

const conditions: Record<WordFilter, SQL> = {
  attention: sql`NOT l.removed AND (NOT ${lemmaHasMeaning(sql`l.id`)} OR ${isReported})`,
  all: sql`NOT l.removed`,
  removed: sql`l.removed`,
};

const used = sql`used AS (
  SELECT wf.lemma_id AS id, count(*) AS n, min(o.id) AS example
  FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id
  GROUP BY wf.lemma_id
)`;
const learnablePos = sql`l.pos NOT IN (${sql.join(
  FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
  sql`, `,
)})`;

export async function listWords(db: Db, options: { language: LearningLanguage; native: NativeLanguage; filter: WordFilter; search?: string; offset?: number; /** Nur dieses Wort */ id?: number }): Promise<WordPage> {
  const search = options.search?.trim();
  // Groß- und Kleinschreibung ist bei LIKE nur in SQLite egal
  const pattern = `%${search?.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  const matches = search
    ? sql`AND (lower(l.base_form) LIKE ${pattern} ESCAPE '\\' OR lower(l.reading) LIKE ${pattern} ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM word_forms f WHERE f.lemma_id = l.id AND lower(f.surface) LIKE ${pattern} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM lemma_meanings m WHERE m.lemma_id = l.id AND lower(m.meaning) LIKE ${pattern} ESCAPE '\\'))`
    : sql``;
  // Gemeldete auch, wenn sie nur in einer Vokabelliste stehen
  const from = sql`FROM lemmas l LEFT JOIN used ON used.id = l.id
    WHERE l.language = ${options.language} AND ((used.id IS NOT NULL AND ${learnablePos}) OR ${isReported})
      ${options.id === undefined ? sql`` : sql`AND l.id = ${options.id}`}`;

  const [counts] = await db.rows<Record<WordFilter, number>>(sql`
    WITH ${used} SELECT
      count(*) FILTER (WHERE ${conditions.attention}) AS attention,
      count(*) FILTER (WHERE ${conditions.all}) AS "all",
      count(*) FILTER (WHERE ${conditions.removed}) AS removed
    ${from}
  `);
  const [{ total }] = await db.rows<{ total: number }>(
    sql`WITH ${used} SELECT count(*) AS total ${from} AND ${conditions[options.filter]} ${matches}`,
  );

  const rows = await db.rows<{
    id: number;
    baseForm: string;
    reading: string | null;
    pos: string;
    removed: number;
    occurrenceCount: number;
    hasScene: number;
    occurrenceId: number | null;
    text: string;
    positionStart: number;
    positionEnd: number;
  }>(sql`
    WITH ${used}, page AS (
      SELECT l.id, l.base_form, l.reading, l.pos, l.removed, coalesce(used.n, 0) AS n, used.example,
        CASE WHEN ${isReported} THEN 0 ELSE 1 END AS rank
      ${from} AND ${conditions[options.filter]} ${matches}
      ORDER BY rank, n DESC, l.id LIMIT ${WORDS_PER_PAGE} OFFSET ${options.offset ?? 0}
    )
    SELECT page.id, page.base_form AS "baseForm", page.reading, page.pos, page.removed, page.n AS "occurrenceCount",
      CASE WHEN EXISTS (
        SELECT 1 FROM word_forms f JOIN occurrences o2 ON o2.form_id = f.id JOIN subtitles s2 ON s2.id = o2.subtitle_id
        JOIN media_units mu ON mu.id = s2.media_unit_id WHERE f.lemma_id = page.id AND mu.jellyfin_item_id IS NOT NULL
      ) THEN 1 ELSE 0 END AS "hasScene",
      o.id AS "occurrenceId", s.text, o.position_start AS "positionStart", o.position_end AS "positionEnd"
    FROM page LEFT JOIN occurrences o ON o.id = page.example LEFT JOIN subtitles s ON s.id = o.subtitle_id
    ORDER BY page.rank, page.n DESC, page.id
  `);

  const meanings = new Map<number, { language: string; meaning: string }[]>();
  if (rows.length) {
    for (const row of await db
      .select()
      .from(lemmaMeanings)
      .where(inArray(lemmaMeanings.lemmaId, rows.map((r) => r.id)))
      .orderBy(lemmaMeanings.position)
      .all()) {
      meanings.set(row.lemmaId, [...(meanings.get(row.lemmaId) ?? []), row]);
    }
  }

  const reports = await reportsFor(db, rows.map((r) => r.id));
  return {
    words: rows.map(({ occurrenceId, text, positionStart, positionEnd, removed, hasScene, ...row }) => ({
      ...row,
      removed: removed === 1,
      hasScene: hasScene === 1,
      meanings: pickMeanings(meanings.get(row.id) ?? [], options.native),
      example: occurrenceId === null ? null : { occurrenceId, text, positionStart, positionEnd },
      reports: reports.get(row.id) ?? [],
    })),
    total,
    counts,
  };
}

/**
 * Zufällige Stelle mit Video, an der das Wort vorkommt, nach Möglichkeit nicht wieder `previous`. Mit `userId` nur aus
 * Folgen, die der Nutzer lernt.
 */
export async function findScene(db: Db, id: number, { previous, userId }: { previous?: number; userId?: number } = {}): Promise<ReviewExample | null> {
  const studied = userId === undefined ? undefined : and(isStudied(userId), isVisible(userId));
  const places = (await findPlaces(db, and(eq(wordForms.lemmaId, id), isNotNull(mediaUnits.jellyfinItemId), studied)!)).map((p) => p.example);
  const others = places.filter((place) => place.subtitleId !== previous);
  const choices = others.length ? others : places;
  return choices[Math.floor(Math.random() * choices.length)] ?? null;
}

/** So viele Stellen zeigt die Liste eines Wortes höchstens */
export const PLACES_SHOWN = 50;

/** Stellen eines Wortes in allen Medien, die der Nutzer sehen darf, die mit Video zuerst. Ein Video haben nur Folgen, die der Nutzer lernt. */
export async function listPlaces(db: Db, userId: number, id: number): Promise<{ total: number; places: ReviewExample[] }> {
  const places = await findPlaces(db, eq(wordForms.lemmaId, id), {
    userId,
    orderBy: [
      sql`CASE WHEN ${mediaUnits.jellyfinItemId} IS NOT NULL AND ${isStudied(userId)} THEN 0 ELSE 1 END`,
      sql`${mediaUnits.mediaId}`,
      sql`coalesce(${mediaUnits.season}, 9000)`,
      sql`coalesce(${mediaUnits.number}, 0)`,
    ],
  });
  return { total: places.length, places: places.slice(0, PLACES_SHOWN).map((place) => place.example) };
}

/**
 * Ändert Lesung und Bedeutungen. Die Bedeutungen gelten für die eigene Sprache des Admins, die in anderen Sprachen
 * bleiben. Ohne Bedeutung ist das Wort für niemanden mehr lernbar. Meldungen dazu sind damit erledigt. Gibt false zurück, wenn es das Wort nicht gibt.
 */
export async function updateWord(db: Db, id: number, change: { reading: string | null; meanings: string[] }, native: NativeLanguage): Promise<boolean> {
  const found = await saveMeanings(db, id, change, native);
  if (found) await dismissReports(db, [id]);
  return found;
}

export async function saveMeanings(db: Db, id: number, change: { reading: string | null; meanings: string[] }, native: NativeLanguage): Promise<boolean> {
  const meanings = [...new Set(change.meanings.map((m) => m.trim()).filter(Boolean))];
  return await db.transaction(async (tx) => {
    const found = await tx
      .update(lemmas)
      .set({ reading: change.reading?.trim() || null })
      .where(eq(lemmas.id, id))
      .returning({ id: lemmas.id, language: lemmas.language })
      .get();
    if (!found) return false;

    const stored = await tx.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).orderBy(lemmaMeanings.position).all();
    // Unverändert. Auch wenn mangels eigener Sprache die englischen zu sehen waren
    if (JSON.stringify(pickMeanings(stored, native)) === JSON.stringify(meanings)) return true;

    const language = MEANING_LANGUAGES[translationLanguage(native, found.language)];
    await tx.delete(lemmaMeanings).where(and(eq(lemmaMeanings.lemmaId, id), meanings.length ? eq(lemmaMeanings.language, language) : undefined)).run();
    if (meanings.length) {
      await tx.insert(lemmaMeanings)
        .values(meanings.map((meaning, position) => ({ lemmaId: id, language, meaning, position })))
        .run();
    }
    return true;
  });
}

/** Entfernt Wörter überall aus der App oder holt sie zurück. Der Lernstand bleibt gespeichert. */
export async function setWordsRemoved(db: Db, ids: number[], removed: boolean): Promise<number> {
  if (removed) await dismissReports(db, ids);
  return (await db.update(lemmas).set({ removed }).where(inArray(lemmas.id, ids)).returning({ id: lemmas.id }).all()).length;
}
