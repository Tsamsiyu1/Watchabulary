import { eq } from "drizzle-orm";

import { TmdbError, type TmdbClient } from "../artwork/tmdb.js";
import type { Db } from "../db/index.js";
import { BOOK, media, type AgeRatingSource } from "../db/schema.js";
import { libraryRefs } from "./libraries.js";
import { JellyfinError, type JellyfinClient, type JellyfinSession } from "../jellyfin/client.js";

/** Freigaben ohne Zahl oder mit einer, die nicht das Alter ist */
const NAMED: Record<string, number> = {
  // USA, Kino und Fernsehen
  G: 0, PG: 10, R: 17, "NC-17": 18, APPROVED: 0, "TV-Y": 0, "TV-G": 0, "TV-PG": 10, "TV-MA": 17,
  // Großbritannien, Australien, Japan, Frankreich, Brasilien
  U: 0, UC: 0, M: 15, L: 0, TP: 0, AL: 0,
};

/** Alter in Jahren aus einer Freigabe wie "FSK-16", "TV-14", "PG-13" oder "R15+", null wenn sie keins nennt. */
export function parseAgeRating(rating: string | null | undefined): number | null {
  const text = rating?.trim().toUpperCase() ?? "";
  // Jellyfin stellt manchmal das Land voran: "US-TV-MA", "DE-16", "GB-U"
  for (const candidate of [text, text.replace(/^[A-Z]{2}[-/:]/, "")]) if (candidate in NAMED) return NAMED[candidate];
  const age = Number(/\d+/.exec(text)?.[0] ?? NaN);
  return age <= 21 ? age : null;
}

export interface RatingSources {
  jellyfin: JellyfinClient | null;
  jellyfinSession: JellyfinSession | null;
  tmdb: TmdbClient | null;
}

/**
 * Holt die Altersfreigabe aus Jellyfin, sonst von TMDB. Von Hand gesetzte bleiben, ebenso die bisherige, wenn keine
 * Quelle eine nennt. Gibt zurück, ob sich etwas geändert hat. Bücher haben keine Quelle.
 */
export async function refreshAgeRating(db: Db, { jellyfin, jellyfinSession, tmdb }: RatingSources, mediaId: number): Promise<boolean> {
  const entry = await db.select().from(media).where(eq(media.id, mediaId)).get();
  if (!entry || entry.type === BOOK || entry.ageRatingSource === "manual") return false;

  const item = jellyfin && jellyfinSession && entry.jellyfinItemId ? await jellyfin.item(jellyfinSession, entry.jellyfinItemId) : null;
  let source: AgeRatingSource = "jellyfin";
  let ageRating = parseAgeRating(item?.officialRating);
  if (ageRating === null && tmdb) {
    source = "tmdb";
    const type = entry.tmdbType === "tv" || entry.tmdbType === "movie" ? entry.tmdbType : entry.type === "movie" ? "movie" : "tv";
    const id = entry.tmdbId ?? (Number(item?.tmdbId) || (await tmdb.search(type, entry.title))?.id);
    if (id) ageRating = (await tmdb.ratings(type, id)).map(parseAgeRating).find((age) => age !== null) ?? null;
  }
  if (ageRating === null || (ageRating === entry.ageRating && source === entry.ageRatingSource)) return false;
  await db.update(media).set({ ageRating, ageRatingSource: source }).where(eq(media.id, mediaId)).run();
  return true;
}

/** Alle Titel. Fällt eine Quelle aus, bricht es ab: Bei den übrigen Titeln ginge es genauso schief. */
export async function refreshAgeRatings(db: Db, sources: RatingSources): Promise<number> {
  let changed = 0;
  for (const { id } of await db.select({ id: media.id }).from(media).orderBy(media.id).all()) {
    if (await refreshAgeRating(db, sources, id)) changed++;
  }
  return changed;
}

export const isRatingSourceError = (error: unknown): error is Error => error instanceof TmdbError || error instanceof JellyfinError;

/** Setzt die Altersfreigabe von Hand, null = wieder aus Jellyfin oder von TMDB. Gibt false zurück, wenn es den Titel nicht gibt. */
export async function setAgeRating(db: Db, mediaId: number, ageRating: number | null): Promise<boolean> {
  const found = await db
    .update(media)
    .set({ ageRating, ageRatingSource: ageRating === null ? null : "manual" })
    .where(eq(media.id, mediaId))
    .returning({ id: media.id })
    .get();
  return found !== undefined;
}

/** Alle Titel für die Auswahl beim Zugriff und die Liste der Altersfreigaben */
export async function listTitles(db: Db) {
  const libraries = await libraryRefs(db);
  const rows = await db
    .select({ id: media.id, title: media.title, libraryId: media.libraryId, language: media.language, ageRating: media.ageRating, ageRatingSource: media.ageRatingSource })
    .from(media)
    .orderBy(media.title)
    .all();
  return rows.map(({ libraryId, ...row }) => ({ ...row, library: libraries.get(libraryId ?? 0) ?? null }));
}
