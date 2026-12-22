import { eq, inArray, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas } from "../db/schema.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { lemmaHasMeaning } from "./learnable.js";

/**
 * Wörterverwaltung für Admins: Lesung und Bedeutungen ändern, Wörter
 * entfernen und zurückholen. Es geht immer um Grundformen, die in den
 * importierten Untertiteln vorkommen (ohne Funktionswörter).
 */
export const wordFilters = ["attention", "all", "removed"] as const;
/** "attention": ohne Bedeutung und deshalb nicht lernbar */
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
  /** Ein Satz, in dem das Wort vorkommt */
  example: { text: string; positionStart: number; positionEnd: number } | null;
}

export interface WordPage {
  words: AdminWord[];
  /** Treffer insgesamt (für die Suche) */
  total: number;
  /** Anzahl je Filter, unabhängig von der Suche */
  counts: Record<WordFilter, number>;
}

const conditions: Record<WordFilter, SQL> = {
  attention: sql`l.removed = 0 AND NOT ${lemmaHasMeaning(sql`l.id`)}`,
  all: sql`l.removed = 0`,
  removed: sql`l.removed = 1`,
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

export function listWords(db: Db, options: { filter: WordFilter; search?: string; offset?: number }): WordPage {
  const search = options.search?.trim();
  const pattern = `%${search?.replace(/[\\%_]/g, "\\$&")}%`;
  const matches = search
    ? sql`AND (l.base_form LIKE ${pattern} ESCAPE '\\' OR l.reading LIKE ${pattern} ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM word_forms f WHERE f.lemma_id = l.id AND f.surface LIKE ${pattern} ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM lemma_meanings m WHERE m.lemma_id = l.id AND m.meaning LIKE ${pattern} ESCAPE '\\'))`
    : sql``;
  const from = sql`FROM lemmas l JOIN used ON used.id = l.id WHERE ${learnablePos}`;

  const counts = db.get<Record<WordFilter, number>>(sql`
    WITH ${used} SELECT
      coalesce(sum(${conditions.attention}), 0) AS attention,
      coalesce(sum(${conditions.all}), 0) AS "all",
      coalesce(sum(${conditions.removed}), 0) AS removed
    ${from}
  `)!;
  const total = db.get<{ total: number }>(
    sql`WITH ${used} SELECT count(*) AS total ${from} AND ${conditions[options.filter]} ${matches}`,
  )!.total;

  const rows = db.all<{
    id: number;
    baseForm: string;
    reading: string | null;
    pos: string;
    removed: number;
    occurrenceCount: number;
    text: string;
    positionStart: number;
    positionEnd: number;
  }>(sql`
    WITH ${used}, page AS (
      SELECT l.id, l.base_form, l.reading, l.pos, l.removed, used.n, used.example
      ${from} AND ${conditions[options.filter]} ${matches}
      ORDER BY used.n DESC, l.id LIMIT ${WORDS_PER_PAGE} OFFSET ${options.offset ?? 0}
    )
    SELECT page.id, page.base_form AS baseForm, page.reading, page.pos, page.removed, page.n AS occurrenceCount,
      s.text, o.position_start AS positionStart, o.position_end AS positionEnd
    FROM page JOIN occurrences o ON o.id = page.example JOIN subtitles s ON s.id = o.subtitle_id
    ORDER BY page.n DESC, page.id
  `);

  const meanings = new Map<number, { language: string; meaning: string }[]>();
  if (rows.length) {
    for (const row of db
      .select()
      .from(lemmaMeanings)
      .where(inArray(lemmaMeanings.lemmaId, rows.map((r) => r.id)))
      .orderBy(lemmaMeanings.position)
      .all()) {
      meanings.set(row.lemmaId, [...(meanings.get(row.lemmaId) ?? []), row]);
    }
  }

  return {
    words: rows.map(({ text, positionStart, positionEnd, removed, ...row }) => ({
      ...row,
      removed: removed === 1,
      meanings: shownMeanings(meanings.get(row.id) ?? []),
      example: { text, positionStart, positionEnd },
    })),
    total,
    counts,
  };
}

/** Dieselben Bedeutungen, die auch die Vokabelliste zeigt. */
const shownMeanings = (all: { language: string; meaning: string }[]) =>
  all.filter((m) => m.language === "eng").map((m) => m.meaning);

/** Gibt false zurück, wenn es das Wort nicht gibt. */
export function updateWord(db: Db, id: number, change: { reading: string | null; meanings: string[] }): boolean {
  const meanings = [...new Set(change.meanings.map((m) => m.trim()).filter(Boolean))];
  return db.transaction((tx) => {
    const { changes } = tx.update(lemmas).set({ reading: change.reading?.trim() || null }).where(eq(lemmas.id, id)).run();
    if (changes === 0) return false;

    const stored = tx.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).orderBy(lemmaMeanings.position).all();
    // Unverändert: Bedeutungen in anderen Sprachen behalten
    if (JSON.stringify(shownMeanings(stored)) === JSON.stringify(meanings)) return true;

    // Die Eingabe ersetzt alles, sonst stünde daneben noch die alte Übersetzung
    tx.delete(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).run();
    if (meanings.length) {
      tx.insert(lemmaMeanings)
        .values(meanings.map((meaning, position) => ({ lemmaId: id, language: "eng", meaning, position })))
        .run();
    }
    return true;
  });
}

/** Entfernt Wörter überall aus der App oder holt sie zurück. Der Lernstand bleibt gespeichert. */
export function setWordsRemoved(db: Db, ids: number[], removed: boolean): number {
  return db.update(lemmas).set({ removed }).where(inArray(lemmas.id, ids)).run().changes;
}
