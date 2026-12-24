import { describe, expect, it } from "vitest";

import type { LibraryMedia } from "../src/api/client";
import { emptyFilter, filterMedia, type LibraryFilter } from "../src/library";

const entry = (title: string, addedAt: string, percent: number, more: object = {}) =>
  ({ title, addedAt, type: "anime", author: null, studying: null, progress: { percent }, units: [{ number: 1 }], ...more }) as unknown as LibraryMedia;

const media = [
  entry("Detektiv Conan", "2026-01-01T00:00:00.000Z", 10, { studying: "some" }),
  entry("Kokoro", "2026-03-01T00:00:00.000Z", 30, { type: "book", author: "Natsume Sōseki" }),
  entry("となりのトトロ", "2026-02-01T00:00:00.000Z", 30, { type: "movie", units: [{ number: null }], studying: "all" }),
];
const titles = (filter: Partial<LibraryFilter>) => filterMedia(media, { ...emptyFilter(), ...filter }).map(({ title }) => title);

describe("Bibliothek filtern", () => {
  it("sucht in Titel und Autor, ohne auf Groß- und Halbbreite zu achten", () => {
    expect(titles({ search: " conan DETEKTIV" })).toEqual(["Detektiv Conan"]);
    expect(titles({ search: "natsume" })).toEqual(["Kokoro"]);
    expect(titles({ search: "ﾄﾄﾛ" })).toEqual(["となりのトトロ"]);
    expect(titles({ search: "naruto" })).toEqual([]);
  });

  it("filtert nach Art und danach, was gelernt wird", () => {
    expect(titles({ kind: "series" })).toEqual(["Detektiv Conan"]);
    expect(titles({ kind: "movies" })).toEqual(["となりのトトロ"]);
    expect(titles({ kind: "books" })).toEqual(["Kokoro"]);
    expect(titles({ studying: "yes" })).toEqual(["Detektiv Conan", "となりのトトロ"]);
    expect(titles({ studying: "no", kind: "movies" })).toEqual([]);
  });

  it("sortiert und behält bei Gleichstand die Reihenfolge", () => {
    expect(titles({ sort: "added" })).toEqual(["Kokoro", "となりのトトロ", "Detektiv Conan"]);
    expect(titles({ sort: "learned" })).toEqual(["Kokoro", "となりのトトロ", "Detektiv Conan"]);
    expect(titles({})).toEqual(media.map(({ title }) => title));
  });
});
