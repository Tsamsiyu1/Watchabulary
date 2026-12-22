import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { BOOK, media, mediaUnits } from "../db/schema.js";
import { TMDB_IMAGE_BASE, type TmdbClient } from "./tmdb.js";

/**
 * Bilder für Serien, Staffeln und Folgen. Quelle ist Jellyfin (über den
 * Bild-Proxy, braucht eine Jellyfin-Verknüpfung) oder TMDB (öffentliche URLs).
 * Bücher haben nur ein Titelbild, es stammt aus der Buchdatei.
 */
export interface MediaArtwork {
  posterUrl: string | null;
  backdropUrl: string | null;
}

export interface UnitArtwork {
  /** Standbild der Folge (16:9) */
  thumbUrl: string | null;
  /** Poster der Staffel */
  seasonPosterUrl: string | null;
}

const jellyfinImage = (itemId: string, type: "Primary" | "Backdrop" = "Primary") =>
  `/api/jellyfin/items/${itemId}/image${type === "Backdrop" ? "?type=Backdrop" : ""}`;
const tmdbImage = (path: string, size: string) => `${TMDB_IMAGE_BASE}/${size}${path}`;

export function mediaArtwork(row: {
  id: number;
  jellyfinItemId: string | null;
  tmdbPosterPath: string | null;
  coverVersion: string | null;
}): MediaArtwork {
  if (row.coverVersion) return { posterUrl: `/api/media/${row.id}/cover?v=${row.coverVersion}`, backdropUrl: null };
  if (row.jellyfinItemId) {
    return { posterUrl: jellyfinImage(row.jellyfinItemId), backdropUrl: jellyfinImage(row.jellyfinItemId, "Backdrop") };
  }
  return { posterUrl: row.tmdbPosterPath ? tmdbImage(row.tmdbPosterPath, "w342") : null, backdropUrl: null };
}

export function unitArtwork(row: {
  jellyfinItemId: string | null;
  jellyfinSeasonId: string | null;
  tmdbStillPath: string | null;
  tmdbSeasonPosterPath: string | null;
}): UnitArtwork {
  return {
    thumbUrl: row.jellyfinItemId
      ? jellyfinImage(row.jellyfinItemId)
      : row.tmdbStillPath
        ? tmdbImage(row.tmdbStillPath, "w300")
        : null,
    seasonPosterUrl: row.jellyfinSeasonId
      ? jellyfinImage(row.jellyfinSeasonId)
      : row.tmdbSeasonPosterPath
        ? tmdbImage(row.tmdbSeasonPosterPath, "w342")
        : null,
  };
}

/**
 * Holt Poster, Staffelposter und Standbilder von TMDB. Ohne gespeicherte
 * TMDB-ID wird nach dem Titel gesucht; mit `tmdbId` lässt sich ein falscher
 * Treffer korrigieren. Gibt zurück, ob etwas gefunden wurde.
 */
export async function refreshTmdbArtwork(
  db: Db,
  tmdb: TmdbClient,
  mediaId: number,
  override?: { tmdbId: number; type: "tv" | "movie" },
): Promise<boolean> {
  const entry = await db.select().from(media).where(eq(media.id, mediaId)).get();
  if (!entry || entry.type === BOOK) return false;
  const units = await db.select().from(mediaUnits).where(eq(mediaUnits.mediaId, mediaId)).all();
  const type = override?.type ?? (units.every((u) => u.number === null) ? "movie" : "tv");

  const id = override?.tmdbId ?? (entry.tmdbType === type ? entry.tmdbId : null);
  const found = id ? await tmdb.details(type, id) : await tmdb.search(type, entry.title);
  if (!found) return false;

  await db.update(media)
    .set({ tmdbType: type, tmdbId: found.id, tmdbPosterPath: found.posterPath })
    .where(eq(media.id, mediaId))
    .run();

  if (type === "tv") {
    const seasons = [...new Set(units.map((u) => u.season ?? 1))];
    for (const seasonNumber of seasons) {
      const season = await tmdb.season(found.id, seasonNumber);
      if (!season) continue;
      for (const unit of units.filter((u) => (u.season ?? 1) === seasonNumber)) {
        const still = season.episodes.find((e) => e.number === unit.number)?.stillPath ?? null;
        await db.update(mediaUnits)
          .set({ tmdbSeasonPosterPath: season.posterPath, tmdbStillPath: still })
          .where(and(eq(mediaUnits.id, unit.id), eq(mediaUnits.mediaId, mediaId)))
          .run();
      }
    }
  }
  return true;
}
