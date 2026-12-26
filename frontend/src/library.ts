import { ref } from "vue";

import { isBook, type LibraryMedia, type LibraryRef, type Media } from "./api/client";
import type { MessageKey } from "./i18n";

/** Arten von Titeln, unabhängig von der Bibliothek, in der sie stehen */
export const mediaKinds = ["series", "movies", "books"] as const;
export type MediaKind = (typeof mediaKinds)[number];
export const kindLabels: Record<MediaKind, MessageKey> = { series: "Series", movies: "Movies", books: "Books" };

/** Ein Film ist, was keine nummerierten Folgen hat. */
export const kindOf = (entry: Pick<Media, "type"> & { units: { number: number | null }[] }): MediaKind =>
  isBook(entry) ? "books" : entry.units.every((unit) => unit.number === null) ? "movies" : "series";

export interface LibraryFilter {
  search: string;
  /** ID der Bibliothek */
  library: number | "all";
  studying: "all" | "yes" | "no";
  sort: "title" | "added" | "learned";
}

export const emptyFilter = (): LibraryFilter => ({ search: "", library: "all", studying: "all", sort: "title" });

/** Gilt, bis die App neu geladen wird, damit die Auswahl nach dem Blick in einen Titel noch da ist. */
export const libraryFilter = ref(emptyFilter());

/** Die Bibliotheken, in denen diese Titel stehen, in fester Reihenfolge. null für Titel ohne eine. */
export const librariesOf = (media: Pick<Media, "library">[]): (LibraryRef | null)[] =>
  [...new Map(media.map(({ library }) => [library?.id ?? Infinity, library])).entries()].sort(([a], [b]) => a - b).map(([, library]) => library);

/** Halbbreite Kana und Großschreibung sollen beim Suchen keine Rolle spielen */
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

/** Zuletzt dazugekommene zuerst, auch Serien mit neuen Folgen */
export const byAdded = (a: LibraryMedia, b: LibraryMedia) => b.addedAt.localeCompare(a.addedAt);

/** Der Server liefert nach Titel sortiert, das bleibt auch bei Gleichstand so. */
export function filterMedia(media: LibraryMedia[], { search, library, studying, sort }: LibraryFilter): LibraryMedia[] {
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const found = media.filter((entry) => {
    const text = normalize(`${entry.title} ${entry.author ?? ""}`);
    return (
      words.every((word) => text.includes(word)) &&
      (library === "all" || entry.library?.id === library) &&
      (studying === "all" || (entry.studying !== null) === (studying === "yes"))
    );
  });
  if (sort === "added") found.sort(byAdded);
  if (sort === "learned") found.sort((a, b) => b.progress.percent - a.progress.percent);
  return found;
}
