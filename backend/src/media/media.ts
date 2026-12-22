import { asc, count, eq, inArray, sql, or } from "drizzle-orm";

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
export async function listMedia(db: Db): Promise<MediaSummary[]> {
  const mediaRows = await db.select().from(media).orderBy(asc(media.title)).all();
  const unitRows = await listUnits(db);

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
export async function getMedia(db: Db, id: number): Promise<MediaSummary | null> {
  const row = await db.select().from(media).where(eq(media.id, id)).get();
  if (!row) return null;
  return toSummary(row, (await listUnits(db)).filter((u) => u.mediaId === id));
}

export async function getMediaUnit(db: Db, id: number): Promise<(MediaUnitSummary & { mediaTitle: string }) | null> {
  const unit = (await listUnits(db, id))[0];
  if (!unit) return null;
  const parent = await db.select({ title: media.title }).from(media).where(eq(media.id, unit.mediaId)).get();
  return { ...unit, mediaTitle: parent?.title ?? "" };
}

/** Löscht eine Episode samt Untertiteln, mit der letzten auch die Serie oder den Film. */
export async function deleteMediaUnit(db: Db, id: number): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const [deleted] = await tx.delete(mediaUnits).where(eq(mediaUnits.id, id)).returning({ mediaId: mediaUnits.mediaId }).all();
    if (!deleted) return false;
    const rest = await tx.select({ id: mediaUnits.id }).from(mediaUnits).where(eq(mediaUnits.mediaId, deleted.mediaId)).get();
    if (!rest) await tx.delete(media).where(eq(media.id, deleted.mediaId)).run();
    return true;
  });
}

async function listUnits(db: Db, id?: number): Promise<MediaUnitSummary[]> {
  return (await db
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
    .all())
    .map(({ jellyfinSeasonId, tmdbStillPath, tmdbSeasonPosterPath, ...unit }) => ({
      ...unit,
      artwork: unitArtwork({ jellyfinItemId: unit.jellyfinItemId, jellyfinSeasonId, tmdbStillPath, tmdbSeasonPosterPath }),
    }));
}

/** Merkt sich Serie/Film und Staffel aus Jellyfin (für Poster und Staffelbilder). */
export async function setJellyfinArtwork(db: Db, unitId: number, ids: { mediaItemId: string | null; seasonId: string | null }) {
  const unit = await db.select({ mediaId: mediaUnits.mediaId }).from(mediaUnits).where(eq(mediaUnits.id, unitId)).get();
  if (!unit) return;
  if (ids.mediaItemId) {
    await db.update(media).set({ jellyfinItemId: ids.mediaItemId }).where(eq(media.id, unit.mediaId)).run();
  }
  await db.update(mediaUnits).set({ jellyfinSeasonId: ids.seasonId }).where(eq(mediaUnits.id, unitId)).run();
}

/** Verknüpft eine Episode mit einem Video in Jellyfin. */
export async function linkMediaUnitToJellyfin(db: Db, id: number, itemId: string | null, mediaSourceId: string | null) {
  await db.update(mediaUnits)
    .set({ jellyfinItemId: itemId, jellyfinMediaSourceId: mediaSourceId })
    .where(eq(mediaUnits.id, id))
    .run();
}

/** Welche Jellyfin-Items schon importiert sind: Item-ID → media_unit-ID. */
/** Gehört das Bild zu etwas Importiertem: Serie, Film, Staffel oder Folge? */
export async function isLibraryImage(db: Db, itemId: string): Promise<boolean> {
  const unit = await db
    .select({ id: mediaUnits.id })
    .from(mediaUnits)
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(or(eq(mediaUnits.jellyfinItemId, itemId), eq(mediaUnits.jellyfinSeasonId, itemId), eq(media.jellyfinItemId, itemId)))
    .limit(1)
    .get();
  return unit !== undefined;
}

export async function unitsByJellyfinItem(db: Db, itemIds: string[]): Promise<Map<string, number>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .select({ id: mediaUnits.id, itemId: mediaUnits.jellyfinItemId })
    .from(mediaUnits)
    .where(inArray(mediaUnits.jellyfinItemId, itemIds))
    .all();
  return new Map(rows.map((row) => [row.itemId!, row.id]));
}
