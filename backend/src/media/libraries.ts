import { asc, count, eq, inArray } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { libraries, media } from "../db/schema.js";
import { chunks } from "../import/import-subtitles.js";

/** So nennt die API eine Bibliothek. Ohne `name` übersetzt das Frontend den Namen zu `type`. */
export interface LibraryRef {
  id: number;
  name: string | null;
  type: string | null;
}

export class LibraryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** Wie das Frontend die mitgelieferten nennt, damit keine zweite mit demselben Namen dazukommt */
const BUILT_IN_NAMES: Record<string, string[]> = {
  anime: ["Anime"],
  series: ["Series", "Serien"],
  movie: ["Movies", "Filme"],
  book: ["Books", "Bücher"],
  drama: ["Drama"],
};

const refColumns = { id: libraries.id, name: libraries.name, type: libraries.type };

export async function libraryRefs(db: Db): Promise<Map<number, LibraryRef>> {
  const rows = await db.select(refColumns).from(libraries).orderBy(asc(libraries.id)).all();
  return new Map(rows.map((row) => [row.id, row]));
}

/** Alle Bibliotheken, auch leere */
export async function listLibraries(db: Db): Promise<(LibraryRef & { titles: number })[]> {
  return await db
    .select({ ...refColumns, titles: count(media.id) })
    .from(libraries)
    .leftJoin(media, eq(media.libraryId, libraries.id))
    .groupBy(libraries.id)
    .orderBy(asc(libraries.id))
    .all();
}

/** Prüft die Auswahl in einem Import, bevor die Analyse beginnt. Ohne Auswahl undefined. */
export async function requireLibrary(db: Db, value: unknown): Promise<number | undefined> {
  if (value === undefined || value === null || value === "") return undefined;
  const id = Number(value);
  const found = Number.isInteger(id) && (await db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, id)).get());
  if (!found) throw new LibraryError(400, "This library does not exist");
  return id;
}

/** Wohin ein neuer Titel kommt: in die gewählte Bibliothek, sonst in die zu seiner Art, sonst in die erste. */
export async function libraryForImport(db: Db, type: string, chosen?: number): Promise<number> {
  const known = [...(await libraryRefs(db)).values()];
  const library = chosen === undefined ? (known.find((entry) => entry.type === type) ?? known[0]) : known.find((entry) => entry.id === chosen);
  if (!library) throw new LibraryError(400, "This library does not exist");
  return library.id;
}

const normalize = (name: string) => name.normalize("NFKC").trim().toLowerCase();

async function requireFreeName(db: Db, name: string, ownId?: number) {
  const taken = [...(await libraryRefs(db)).values()].some(
    (entry) => entry.id !== ownId && (entry.name ? [entry.name] : (BUILT_IN_NAMES[entry.type ?? ""] ?? [entry.type ?? ""])).some((other) => normalize(other) === normalize(name)),
  );
  if (taken) throw new LibraryError(409, "There is already a library with this name");
}

export async function createLibrary(db: Db, name: string): Promise<LibraryRef> {
  return await db.transaction(async (tx) => {
    await requireFreeName(tx, name);
    return (await tx.insert(libraries).values({ name }).returning(refColumns).get())!;
  });
}

export async function renameLibrary(db: Db, id: number, name: string): Promise<void> {
  await db.transaction(async (tx) => {
    await requireFreeName(tx, name, id);
    const found = await tx.update(libraries).set({ name }).where(eq(libraries.id, id)).returning({ id: libraries.id }).get();
    if (!found) throw new LibraryError(404, "This library does not exist");
  });
}

/** Verschiebt Titel in eine andere Bibliothek. Gibt zurück, wie viele es davon gab. */
export async function moveMedia(db: Db, mediaIds: number[], libraryId: number): Promise<number> {
  return await db.transaction(async (tx) => {
    await requireLibrary(tx, libraryId);
    let moved = 0;
    for (const ids of chunks([...new Set(mediaIds)])) {
      moved += (await tx.update(media).set({ libraryId }).where(inArray(media.id, ids)).returning({ id: media.id }).all()).length;
    }
    return moved;
  });
}

/**
 * Löscht eine Bibliothek, nie ihre Titel: Die kommen nach `moveTo`. Eine selbst angelegte übernimmt dann auch, dass
 * neue Titel dieser Art dort vorgeschlagen werden.
 */
export async function deleteLibrary(db: Db, id: number, moveTo?: number): Promise<void> {
  await db.transaction(async (tx) => {
    const known = await listLibraries(tx);
    const library = known.find((entry) => entry.id === id);
    if (!library) throw new LibraryError(404, "This library does not exist");
    if (known.length === 1) throw new LibraryError(409, "The last library cannot be deleted");
    if (library.titles && moveTo === undefined) throw new LibraryError(409, "Choose another library for the titles in this one first");
    const target = known.find((entry) => entry.id === moveTo);
    if (moveTo !== undefined && (!target || moveTo === id)) throw new LibraryError(400, "This library does not exist");
    if (target) await tx.update(media).set({ libraryId: target.id }).where(eq(media.libraryId, id)).run();
    await tx.delete(libraries).where(eq(libraries.id, id)).run();
    if (target && !target.type && library.type) await tx.update(libraries).set({ type: library.type }).where(eq(libraries.id, target.id)).run();
  });
}
