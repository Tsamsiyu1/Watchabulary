import { describe, expect, it } from "vitest";

import type { LibraryMedia } from "../src/api/client";
import { libraryName } from "../src/libraries";
import { emptyFilter, filterMedia, librariesOf, type LibraryFilter } from "../src/library";

const entry = (title: string, addedAt: string, percent: number, more: object = {}) =>
  ({ title, addedAt, type: "anime", library: { id: 1, name: null, type: "anime" }, author: null, studying: null, progress: { percent }, units: [{ number: 1 }], ...more }) as unknown as LibraryMedia;

const media = [
  entry("Detektiv Conan", "2026-01-01T00:00:00.000Z", 10, { studying: "some" }),
  entry("Kokoro", "2026-03-01T00:00:00.000Z", 30, { type: "book", library: { id: 4, name: null, type: "book" }, author: "Natsume Sōseki" }),
  entry("となりのトトロ", "2026-02-01T00:00:00.000Z", 30, { type: "movie", library: { id: 7, name: "Kinder", type: null }, units: [{ number: null }], studying: "all" }),
];
const titles = (filter: Partial<LibraryFilter>) => filterMedia(media, { ...emptyFilter(), ...filter }).map(({ title }) => title);

describe("Bibliothek filtern", () => {
  it("sucht in Titel und Autor, ohne auf Groß- und Halbbreite zu achten", () => {
    expect(titles({ search: " conan DETEKTIV" })).toEqual(["Detektiv Conan"]);
    expect(titles({ search: "natsume" })).toEqual(["Kokoro"]);
    expect(titles({ search: "ﾄﾄﾛ" })).toEqual(["となりのトトロ"]);
    expect(titles({ search: "naruto" })).toEqual([]);
  });

  it("filtert nach Bibliothek und danach, was gelernt wird", () => {
    expect(titles({ library: 1 })).toEqual(["Detektiv Conan"]);
    expect(titles({ library: 7 })).toEqual(["となりのトトロ"]);
    expect(titles({ library: 4 })).toEqual(["Kokoro"]);
    expect(titles({ studying: "yes" })).toEqual(["Detektiv Conan", "となりのトトロ"]);
    expect(titles({ studying: "no", library: 7 })).toEqual([]);
  });

  it("zeigt jede Bibliothek einmal, die mitgelieferten zuerst", () => {
    expect(librariesOf([...media, media[0]]).map(libraryName)).toEqual(["Anime", "Books", "Kinder"]);
  });

  it("sortiert und behält bei Gleichstand die Reihenfolge", () => {
    expect(titles({ sort: "added" })).toEqual(["Kokoro", "となりのトトロ", "Detektiv Conan"]);
    expect(titles({ sort: "learned" })).toEqual(["Kokoro", "となりのトトロ", "Detektiv Conan"]);
    expect(titles({})).toEqual(media.map(({ title }) => title));
  });
});
