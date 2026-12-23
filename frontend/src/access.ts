import type { Access, AdminTitle } from "./api/client";

/** Bibliotheken der App (media.type). Andere kommen dazu, sobald es Titel davon gibt. */
const LIBRARY_NAMES: Record<string, string> = { anime: "Anime", series: "Series", movie: "Movies", book: "Books" };

export const libraryName = (type: string) => LIBRARY_NAMES[type] ?? type;
export const libraryTypes = (titles: AdminTitle[], access?: Access) => [
  ...new Set([...Object.keys(LIBRARY_NAMES), ...titles.map((title) => title.type), ...(access?.libraries ?? [])]),
];

/** Zur Auswahl angebotene Altersstufen */
export const AGES = [0, 6, 10, 12, 14, 16, 18];
/** Dazu das eingestellte Alter, falls es keine der üblichen Stufen ist */
export const agesWith = (age: number | null) => (age === null || AGES.includes(age) ? AGES : [...AGES, age].sort((a, b) => a - b));

/** Was Bibliothek und Altersfreigabe ergeben, ohne Ausnahmen. Dieselbe Regel wie im Server (users/access.ts). */
export const allowedByRules = (access: Access, title: AdminTitle) =>
  (access.libraries === null || access.libraries.includes(title.type)) &&
  (access.maxAge === null || (title.ageRating === null ? access.allowUnrated : title.ageRating <= access.maxAge));

export const isAllowed = (access: Access, title: AdminTitle) =>
  access.titles.find((entry) => entry.mediaId === title.id)?.allowed ?? allowedByRules(access, title);

/** Kurz in einer Zeile, z. B. "Anime, Movies · up to age 12 · 1 exception" */
export function describeAccess(access: Access): string {
  const libraries = access.libraries === null ? "All libraries" : access.libraries.map(libraryName).join(", ") || "No library";
  const exceptions = access.titles.length;
  return [
    libraries,
    access.maxAge === null ? null : `up to age ${access.maxAge}${access.allowUnrated ? " or unrated" : ""}`,
    exceptions ? `${exceptions} ${exceptions === 1 ? "exception" : "exceptions"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
