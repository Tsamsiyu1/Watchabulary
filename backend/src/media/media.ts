import { and, asc, count, eq, inArray, max, sql, or, type SQLWrapper } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { mediaArtwork, unitArtwork, type MediaArtwork, type UnitArtwork } from "../artwork/artwork.js";
import { media, mediaCovers, mediaUnits, subtitles } from "../db/schema.js";
import type { LearningLanguage } from "../languages.js";
import { libraryRefs, type LibraryRef } from "./libraries.js";
import { isVisible } from "../users/access.js";

/*
 * Mit `userId` liefern die Abfragen hier nur, was dieser Nutzer in seiner Lernsprache sehen darf (siehe users/access.ts).
 * Ohne ist alles da, das ist nur für Admins und interne Abläufe gedacht.
 */
const visibleTo = (userId: number | undefined, mediaId: SQLWrapper) => (userId === undefined ? undefined : isVisible(userId, mediaId));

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
  library: LibraryRef | null;
  language: LearningLanguage;
  /** Nur bei Büchern */
  author: string | null;
  artwork: MediaArtwork;
  /** "tv" oder "movie", falls bei TMDB gefunden */
  tmdbType: string | null;
  tmdbId: number | null;
  /** Altersfreigabe in Jahren, null = unbekannt */
  ageRating: number | null;
  units: MediaUnitSummary[];
}

/** Alle Serien, Filme und Bücher mit ihren Episoden, alphabetisch bzw. nach Staffel/Folge. `addedAt` ist der Import der neuesten Folge. */
export async function listMedia(db: Db, userId?: number): Promise<(MediaSummary & { addedAt: Date })[]> {
  const mediaRows = await db.select().from(media).where(visibleTo(userId, media.id)).orderBy(asc(media.title)).all();
  const unitRows = await listUnits(db);
  const libraries = await libraryRefs(db);

  const newest = await db.select({ mediaId: mediaUnits.mediaId, addedAt: max(mediaUnits.createdAt) }).from(mediaUnits).groupBy(mediaUnits.mediaId).all();
  const addedAt = new Map(newest.map((row) => [row.mediaId, row.addedAt]));

  return mediaRows.map((m) => ({ ...toSummary(m, unitRows.filter((u) => u.mediaId === m.id), libraries), addedAt: addedAt.get(m.id) ?? m.createdAt }));
}

const toSummary = (m: typeof media.$inferSelect, units: MediaUnitSummary[], libraries: Map<number, LibraryRef>): MediaSummary => ({
  id: m.id,
  title: m.title,
  type: m.type,
  library: libraries.get(m.libraryId ?? 0) ?? null,
  language: m.language,
  author: m.author,
  artwork: mediaArtwork(m),
  tmdbType: m.tmdbType,
  tmdbId: m.tmdbId,
  ageRating: m.ageRating,
  units,
});

/** Eine Serie bzw. ein Film mit allen Folgen. */
export async function getMedia(db: Db, id: number, userId?: number): Promise<MediaSummary | null> {
  const row = await db.select().from(media).where(and(eq(media.id, id), visibleTo(userId, media.id))).get();
  if (!row) return null;
  return toSummary(row, (await listUnits(db)).filter((u) => u.mediaId === id), await libraryRefs(db));
}

export async function getMediaUnit(db: Db, id: number, userId?: number): Promise<(MediaUnitSummary & { mediaTitle: string; mediaType: string; mediaLanguage: LearningLanguage }) | null> {
  const unit = (await listUnits(db, id))[0];
  if (!unit) return null;
  const parent = await db.select({ title: media.title, type: media.type, language: media.language }).from(media).where(and(eq(media.id, unit.mediaId), visibleTo(userId, media.id))).get();
  return parent ? { ...unit, mediaTitle: parent.title, mediaType: parent.type, mediaLanguage: parent.language } : null;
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

/** Löscht ein Werk mit allen Folgen bzw. Kapiteln. Der Lernstand der Wörter bleibt. */
export async function deleteMedia(db: Db, id: number): Promise<boolean> {
  return (await db.delete(media).where(eq(media.id, id)).returning({ id: media.id }).all()).length > 0;
}

export async function getCover(db: Db, id: number, userId: number): Promise<{ contentType: string; data: Uint8Array } | null> {
  const row = await db.select().from(mediaCovers).where(and(eq(mediaCovers.mediaId, id), isVisible(userId, mediaCovers.mediaId))).get();
  return row ? { contentType: row.contentType, data: Buffer.from(row.data, "base64") } : null;
}

/** Welche Bücher aus BookOrbit in dieser Sprache schon importiert sind: ID dort → media-ID */
export async function mediaByBookOrbitId(db: Db, ids: number[], language: LearningLanguage): Promise<Map<number, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: media.id, bookorbitId: media.bookorbitId }).from(media).where(and(inArray(media.bookorbitId, ids), eq(media.language, language))).all();
  return new Map(rows.map((row) => [row.bookorbitId!, row.id]));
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

/** Gehört das Bild zu etwas Importiertem, das der Nutzer sehen darf: Serie, Film, Staffel oder Folge? */
export async function isLibraryImage(db: Db, itemId: string, userId: number): Promise<boolean> {
  const unit = await db
    .select({ id: mediaUnits.id })
    .from(mediaUnits)
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(and(or(eq(mediaUnits.jellyfinItemId, itemId), eq(mediaUnits.jellyfinSeasonId, itemId), eq(media.jellyfinItemId, itemId)), isVisible(userId)))
    .limit(1)
    .get();
  return unit !== undefined;
}

/** Welche Jellyfin-Items in dieser Sprache schon importiert sind: Item-ID → media_unit-ID. */
export async function unitsByJellyfinItem(db: Db, itemIds: string[], language: LearningLanguage): Promise<Map<string, number>> {
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .select({ id: mediaUnits.id, itemId: mediaUnits.jellyfinItemId })
    .from(mediaUnits)
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(and(inArray(mediaUnits.jellyfinItemId, itemIds), eq(media.language, language)))
    .all();
  return new Map(rows.map((row) => [row.itemId!, row.id]));
}
