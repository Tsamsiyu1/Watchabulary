import { asc, count, eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { media, mediaUnits, subtitles } from "../db/schema.js";

export interface MediaUnitSummary {
  id: number;
  mediaId: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
  subtitleCount: number;
}

export interface MediaSummary {
  id: number;
  title: string;
  type: string;
  language: string;
  units: MediaUnitSummary[];
}

/** Alle Serien/Filme mit ihren Episoden, alphabetisch bzw. nach Staffel/Folge. */
export function listMedia(db: Db): MediaSummary[] {
  const mediaRows = db.select().from(media).orderBy(asc(media.title)).all();
  const unitRows = listUnits(db);

  return mediaRows.map((m) => ({
    id: m.id,
    title: m.title,
    type: m.type,
    language: m.language,
    units: unitRows.filter((u) => u.mediaId === m.id),
  }));
}

export function getMediaUnit(db: Db, id: number): (MediaUnitSummary & { mediaTitle: string }) | null {
  const unit = listUnits(db, id)[0];
  if (!unit) return null;
  const parent = db.select({ title: media.title }).from(media).where(eq(media.id, unit.mediaId)).get();
  return { ...unit, mediaTitle: parent?.title ?? "" };
}

export function deleteMediaUnit(db: Db, id: number): boolean {
  return db.delete(mediaUnits).where(eq(mediaUnits.id, id)).run().changes > 0;
}

function listUnits(db: Db, id?: number): MediaUnitSummary[] {
  return db
    .select({
      id: mediaUnits.id,
      mediaId: mediaUnits.mediaId,
      season: mediaUnits.season,
      number: mediaUnits.number,
      title: mediaUnits.title,
      type: mediaUnits.type,
      subtitleCount: count(subtitles.id),
    })
    .from(mediaUnits)
    .leftJoin(subtitles, eq(subtitles.mediaUnitId, mediaUnits.id))
    .where(id === undefined ? undefined : eq(mediaUnits.id, id))
    .groupBy(mediaUnits.id)
    .orderBy(sql`${mediaUnits.season} IS NULL`, asc(mediaUnits.season), asc(mediaUnits.number))
    .all();
}
