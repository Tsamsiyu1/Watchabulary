import { asc, count, eq, inArray, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { mediaArtwork, unitArtwork, type MediaArtwork, type UnitArtwork } from "../artwork/artwork.js";
import { media, mediaUnits, subtitles } from "../db/schema.js";

export interface MediaUnitSummary {
  id: number;
  mediaId: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
  subtitleCount: number;
  /** Verknüpftes Jellyfin-Video, sonst null */
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
  artwork: UnitArtwork;
}

export interface MediaSummary {
  id: number;
  title: string;
  type: string;
  language: string;
  artwork: MediaArtwork;
  /** "tv" oder "movie", falls bei TMDB gefunden */
  tmdbType: string | null;
  tmdbId: number | null;
  units: MediaUnitSummary[];
}

/** Alle Serien/Filme mit ihren Episoden, alphabetisch bzw. nach Staffel/Folge. */
export function listMedia(db: Db): MediaSummary[] {
  const mediaRows = db.select().from(media).orderBy(asc(media.title)).all();
  const unitRows = listUnits(db);

  return mediaRows.map((m) => toSummary(m, unitRows.filter((u) => u.mediaId === m.id)));
}

const toSummary = (m: typeof media.$inferSelect, units: MediaUnitSummary[]): MediaSummary => ({
  id: m.id,
  title: m.title,
  type: m.type,
  language: m.language,
  artwork: mediaArtwork(m),
  tmdbType: m.tmdbType,
  tmdbId: m.tmdbId,
  units,
});

/** Eine Serie bzw. ein Film mit allen Folgen. */
export function getMedia(db: Db, id: number): MediaSummary | null {
  const row = db.select().from(media).where(eq(media.id, id)).get();
  if (!row) return null;
  return toSummary(row, listUnits(db).filter((u) => u.mediaId === id));
}

export function getMediaUnit(db: Db, id: number): (MediaUnitSummary & { mediaTitle: string }) | null {
  const unit = listUnits(db, id)[0];
  if (!unit) return null;
  const parent = db.select({ title: media.title }).from(media).where(eq(media.id, unit.mediaId)).get();
  return { ...unit, mediaTitle: parent?.title ?? "" };
}

/** Löscht eine Episode samt Untertiteln, mit der letzten auch die Serie oder den Film. */
export function deleteMediaUnit(db: Db, id: number): boolean {
  return db.transaction((tx) => {
    const [deleted] = tx.delete(mediaUnits).where(eq(mediaUnits.id, id)).returning({ mediaId: mediaUnits.mediaId }).all();
    if (!deleted) return false;
    const rest = tx.select({ id: mediaUnits.id }).from(mediaUnits).where(eq(mediaUnits.mediaId, deleted.mediaId)).get();
    if (!rest) tx.delete(media).where(eq(media.id, deleted.mediaId)).run();
    return true;
  });
}

function listUnits(db: Db, id?: number): MediaUnitSummary[] {
  return db
    .select({
      jellyfinSeasonId: mediaUnits.jellyfinSeasonId,
      tmdbStillPath: mediaUnits.tmdbStillPath,
      tmdbSeasonPosterPath: mediaUnits.tmdbSeasonPosterPath,
      id: mediaUnits.id,
      mediaId: mediaUnits.mediaId,
      season: mediaUnits.season,
      number: mediaUnits.number,
      title: mediaUnits.title,
      type: mediaUnits.type,
      subtitleCount: count(subtitles.id),
      jellyfinItemId: mediaUnits.jellyfinItemId,
      jellyfinMediaSourceId: mediaUnits.jellyfinMediaSourceId,
    })
    .from(mediaUnits)
    .leftJoin(subtitles, eq(subtitles.mediaUnitId, mediaUnits.id))
    .where(id === undefined ? undefined : eq(mediaUnits.id, id))
    .groupBy(mediaUnits.id)
    .orderBy(sql`${mediaUnits.season} IS NULL`, asc(mediaUnits.season), asc(mediaUnits.number))
    .all()
    .map(({ jellyfinSeasonId, tmdbStillPath, tmdbSeasonPosterPath, ...unit }) => ({
      ...unit,
      artwork: unitArtwork({ jellyfinItemId: unit.jellyfinItemId, jellyfinSeasonId, tmdbStillPath, tmdbSeasonPosterPath }),
    }));
}

/** Merkt sich Serie/Film und Staffel aus Jellyfin (für Poster und Staffelbilder). */
export function setJellyfinArtwork(db: Db, unitId: number, ids: { mediaItemId: string | null; seasonId: string | null }) {
  const unit = db.select({ mediaId: mediaUnits.mediaId }).from(mediaUnits).where(eq(mediaUnits.id, unitId)).get();
  if (!unit) return;
  if (ids.mediaItemId) db.update(media).set({ jellyfinItemId: ids.mediaItemId }).where(eq(media.id, unit.mediaId)).run();
  db.update(mediaUnits).set({ jellyfinSeasonId: ids.seasonId }).where(eq(mediaUnits.id, unitId)).run();
}

/** Verknüpft eine Episode mit einem Video in Jellyfin. */
export function linkMediaUnitToJellyfin(db: Db, id: number, itemId: string | null, mediaSourceId: string | null) {
  db.update(mediaUnits)
    .set({ jellyfinItemId: itemId, jellyfinMediaSourceId: mediaSourceId })
    .where(eq(mediaUnits.id, id))
    .run();
}

/** Welche Jellyfin-Items schon importiert sind: Item-ID → media_unit-ID. */
export function unitsByJellyfinItem(db: Db, itemIds: string[]): Map<string, number> {
  if (itemIds.length === 0) return new Map();
  const rows = db
    .select({ id: mediaUnits.id, itemId: mediaUnits.jellyfinItemId })
    .from(mediaUnits)
    .where(inArray(mediaUnits.jellyfinItemId, itemIds))
    .all();
  return new Map(rows.map((row) => [row.itemId!, row.id]));
}
