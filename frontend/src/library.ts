import { ref } from "vue";

import { isBook, type LibraryMedia, type Media } from "./api/client";
import type { MessageKey } from "./i18n";

/** Arten von Titeln, in der Reihenfolge, in der die Bibliothek sie zeigt. */
export const mediaKinds = ["series", "movies", "books"] as const;
export type MediaKind = (typeof mediaKinds)[number];
export const kindLabels: Record<MediaKind, MessageKey> = { series: "Series", movies: "Movies", books: "Books" };

/** Ein Film ist, was keine nummerierten Folgen hat. */
export const kindOf = (entry: Pick<Media, "type"> & { units: { number: number | null }[] }): MediaKind =>
  isBook(entry) ? "books" : entry.units.every((unit) => unit.number === null) ? "movies" : "series";

export interface LibraryFilter {
  search: string;
  kind: MediaKind | "all";
  studying: "all" | "yes" | "no";
  sort: "title" | "added" | "learned";
}

export const emptyFilter = (): LibraryFilter => ({ search: "", kind: "all", studying: "all", sort: "title" });

/** Gilt, bis die App neu geladen wird, damit die Auswahl nach dem Blick in einen Titel noch da ist. */
export const libraryFilter = ref(emptyFilter());

/** Halbbreite Kana und Großschreibung sollen beim Suchen keine Rolle spielen */
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

/** Zuletzt dazugekommene zuerst, auch Serien mit neuen Folgen */
export const byAdded = (a: LibraryMedia, b: LibraryMedia) => b.addedAt.localeCompare(a.addedAt);

/** Der Server liefert nach Titel sortiert, das bleibt auch bei Gleichstand so. */
export function filterMedia(media: LibraryMedia[], { search, kind, studying, sort }: LibraryFilter): LibraryMedia[] {
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const found = media.filter((entry) => {
    const text = normalize(`${entry.title} ${entry.author ?? ""}`);
    return (
      words.every((word) => text.includes(word)) &&
      (kind === "all" || kindOf(entry) === kind) &&
      (studying === "all" || (entry.studying !== null) === (studying === "yes"))
    );
  });
  if (sort === "added") found.sort(byAdded);
  if (sort === "learned") found.sort((a, b) => b.progress.percent - a.progress.percent);
  return found;
}
