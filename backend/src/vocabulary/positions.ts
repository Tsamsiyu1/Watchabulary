import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import type { LearningMode } from "../db/schema.js";
import { isVisible } from "../users/access.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { lemmaIsLearnable, stageOf } from "./learnable.js";

/** In so viele gleich lange Abschnitte zerlegt der Fortschrittsbalken eine Folge oder ein ganzes Werk. */
export const SECTIONS = 100;
/** Feinster Anteil in WordPositions, die höchste Ziffer zur Basis 36 */
const FULL = 35;

/**
 * Wo die Wörter der Lernstufen liegen: je Abschnitt ein Zeichen von "0" (keins) bis "z" (alle Wörter dort). "-" heißt,
 * dass in dem Abschnitt nichts Lernbares vorkommt. Als Text, weil eine Serie davon viele braucht.
 */
export interface WordPositions {
  learned: string;
  learning: string;
  planned: string;
}

export interface MediaPositions {
  /** Alle Folgen hintereinander */
  media: WordPositions;
  units: Record<number, WordPositions>;
}

const parts = ["learned", "learning", "planned"] as const;
type Counts = Record<(typeof parts)[number] | "total", number>;

const emptySections = (): Counts[] => Array.from({ length: SECTIONS }, () => ({ total: 0, learned: 0, learning: 0, planned: 0 }));

function add(to: Counts, from: Counts) {
  to.total += from.total;
  for (const part of parts) to[part] += from[part];
}

function encode(sections: Counts[]): WordPositions {
  // Aufgerundet, damit auch ein einzelnes Wort nicht verloren geht
  const line = (part: (typeof parts)[number]) =>
    sections.map((section) => (section.total ? Math.ceil((section[part] / section.total) * FULL).toString(36) : "-")).join("");
  return { learned: line("learned"), learning: line("learning"), planned: line("planned") };
}

/**
 * Verteilung der Lernstufen über ein Werk und seine Folgen, mit `unitId` nur für diese Folge. Anders als beim Fortschritt
 * (getProgress) zählt jedes Vorkommen, denn ein Wort liegt überall dort, wo es gesprochen wird. Ignorierte Wörter zählen
 * nicht mit. Null, wenn der Nutzer das Werk nicht sehen darf oder es leer ist.
 */
export async function getPositions(db: Db, userId: number, mode: LearningMode, only: { mediaId: number } | { unitId: number }): Promise<MediaPositions | null> {
  const wholeMedia = "mediaId" in only;
  const progressTarget = mode === "form" ? sql`lp.form_id = wf.id` : sql`lp.lemma_id = wf.lemma_id`;
  const functionWords = sql.join(
    FUNCTION_WORD_POS.map((pos) => sql`${pos}`),
    sql`, `,
  );
  // Für viele Folgen lohnt es sich, die Stufe jeder Form nur einmal zu bestimmen, für eine einzelne nicht
  const once = wholeMedia ? sql`MATERIALIZED` : sql`NOT MATERIALIZED`;
  // In bigint, sonst läuft die Multiplikation in Postgres bei langen Videos über
  const rows = await db.rows<Counts & { unit: number; section: number }>(sql`
    WITH units AS MATERIALIZED (
      SELECT mu.id, max(s.end_time) + 1 AS length
      FROM media_units mu JOIN subtitles s ON s.media_unit_id = mu.id
      WHERE ${wholeMedia ? sql`mu.media_id = ${only.mediaId}` : sql`mu.id = ${only.unitId}`} AND ${isVisible(userId, sql`mu.media_id`)}
      GROUP BY mu.id
    ), forms AS ${once} (
      SELECT wf.id, ${stageOf(sql`lp.status`, sql`lp.card`)} AS stage
      FROM word_forms wf
      JOIN lemmas l ON l.id = wf.lemma_id
      LEFT JOIN learning_progress lp ON lp.user_id = ${userId} AND ${progressTarget}
      WHERE l.pos NOT IN (${functionWords}) AND ${lemmaIsLearnable(sql`l.id`)}
    )
    SELECT units.id AS unit, CAST(${SECTIONS} AS bigint) * s.start_time / units.length AS section,
      count(*) AS total,
      count(*) FILTER (WHERE forms.stage = 'learned') AS learned,
      count(*) FILTER (WHERE forms.stage = 'learning') AS learning,
      count(*) FILTER (WHERE forms.stage = 'planned') AS planned
    FROM units
    JOIN subtitles s ON s.media_unit_id = units.id
    JOIN occurrences o ON o.subtitle_id = s.id
    JOIN forms ON forms.id = o.form_id
    WHERE forms.stage <> 'ignored'
    GROUP BY 1, 2
  `);
  if (!rows.length) return null;

  const units = new Map<number, Counts[]>();
  for (const row of rows) {
    const sections = units.get(row.unit) ?? emptySections();
    units.set(row.unit, sections);
    add(sections[Math.min(row.section, SECTIONS - 1)]!, row);
  }

  const whole = emptySections();
  const order = wholeMedia ? await unitOrder(db, only.mediaId) : [...units.keys()];
  const shown = order.filter((id) => units.has(id));
  shown.forEach((id, index) => units.get(id)!.forEach((section, i) => add(whole[Math.floor((index * SECTIONS + i) / shown.length)]!, section)));

  return { media: encode(whole), units: Object.fromEntries([...units].map(([id, sections]) => [id, encode(sections)])) };
}

/** Folgen in der Reihenfolge der Serie, wie in listMedia */
const unitOrder = async (db: Db, mediaId: number) =>
  (
    await db.rows<{ id: number }>(sql`SELECT id FROM media_units WHERE media_id = ${mediaId} ORDER BY CASE WHEN season IS NULL THEN 1 ELSE 0 END, season, number, id`)
  ).map((row) => row.id);
