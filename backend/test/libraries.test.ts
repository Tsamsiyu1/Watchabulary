import { readFileSync } from "node:fs";
import { join } from "node:path";

import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { config } from "../src/config.js";
import type { Db } from "../src/db/index.js";
import { media, serverSettings, userLibraries, users } from "../src/db/schema.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import type { LibraryRef } from "../src/media/libraries.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { epub, upload } from "./helpers/books.js";
import { createEmptyDb, createTestDb } from "./helpers/db.js";
import { createFakeJellyfin, EPISODE_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

const [ANIME, SERIES, MOVIES, BOOKS] = [1, 2, 3, 4];
const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let kid: string;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (method: Method, url: string, payload?: object, cookie = admin) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", { username, password: "geheim123" }, ""));
const send = (url: string, fields: Record<string, string>, file: { name: string; data: Uint8Array }) => {
  const { payload, headers } = upload(fields, file);
  return app.inject({ method: "POST", url, payload, headers: { ...headers, origin: ORIGIN, cookie: admin } });
};
const importFile = (title: string, episode: number, fields: Record<string, string> = {}) =>
  send("/api/import", { title, episode: String(episode), language: "ja", ...fields }, { name: "a.srt", data: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\n猫がいます。\n") });
const create = async (name: string): Promise<number> => (await call("POST", "/api/admin/libraries", { name })).json().id;
/** Titel → Bibliothek, wie sie der Nutzer sieht */
const shown = async (cookie = admin) =>
  Object.fromEntries(((await call("GET", "/api/media", undefined, cookie)).json() as { title: string; library: LibraryRef }[]).map((entry) => [entry.title, entry.library.id]));

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

describe("Bibliotheken", () => {
  beforeEach(async () => {
    db = await createTestDb();
    app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }), jellyfin: createFakeJellyfin().client, jellyfinSession: SHARED_SESSION });
    admin = await signUp("marcel");
    kid = await signUp("kind");
  });

  it("gibt es zu Beginn vier, eigene kommen dazu", async () => {
    const id = await create("  Kinder ");
    expect((await call("GET", "/api/admin/libraries")).json()).toEqual([
      ...["anime", "series", "movie", "book"].map((type, i) => ({ id: i + 1, name: null, type, titles: 0 })),
      { id, name: "Kinder", type: null, titles: 0 },
    ]);
    // Auch nicht wie eine mitgelieferte in einer der beiden Sprachen
    for (const name of ["kinder", "Anime", "Filme", "Movies"]) expect((await call("POST", "/api/admin/libraries", { name })).statusCode, name).toBe(409);
    expect((await call("POST", "/api/admin/libraries", { name: " " })).statusCode).toBe(400);
    expect((await call("PUT", `/api/admin/libraries/${ANIME}`, { name: "Zeichentrick" })).statusCode).toBe(204);
    expect((await call("PUT", `/api/admin/libraries/${id}`, { name: "KINDER" })).statusCode).toBe(204);
    expect((await call("PUT", `/api/admin/libraries/${id}`, { name: "Zeichentrick" })).statusCode).toBe(409);
    expect((await call("PUT", "/api/admin/libraries/99", { name: "X" })).statusCode).toBe(404);
  });

  it("nehmen neue Titel aus jedem Import auf, vorhandene bleiben, wo sie sind", async () => {
    const id = await create("Kinder");
    expect((await importFile("Conan", 1)).statusCode).toBe(201);
    expect((await importFile("Totoro", 1, { libraryId: String(id) })).statusCode).toBe(201);
    expect((await importFile("Totoro", 2, { libraryId: String(SERIES) })).statusCode).toBe(201);
    expect((await call("POST", "/api/jellyfin/import", { itemId: EPISODE_ID, libraryId: id })).statusCode).toBe(201);
    expect((await send("/api/books/import", { libraryId: String(id) }, { name: "a.epub", data: epub({ title: "Buch" }) })).statusCode).toBe(201);
    expect((await send("/api/books/import", {}, { name: "b.epub", data: epub({ title: "Anderes Buch" }) })).statusCode).toBe(201);
    const { Conan, Totoro, Buch, "Anderes Buch": other, ...jellyfin } = await shown();
    expect([Conan, Totoro, Buch, other]).toEqual([ANIME, id, id, BOOKS]);
    expect(Object.values(jellyfin)).toEqual([id]);
  });

  it("lehnen Importe in eine unbekannte ab", async () => {
    const wrong = { error: "This library does not exist" };
    expect((await importFile("Conan", 1, { libraryId: "99" })).json()).toEqual(wrong);
    expect((await call("POST", "/api/jellyfin/import", { itemId: EPISODE_ID, libraryId: 99 })).json()).toEqual(wrong);
    expect((await send("/api/books/import", { libraryId: "x" }, { name: "a.epub", data: epub() })).json()).toEqual(wrong);
    expect(await shown()).toEqual({});
  });

  it("bestimmen nach dem Verschieben, wer einen Titel sieht", async () => {
    const id = await create("Kinder");
    const conan = (await importFile("Conan", 1)).json().mediaId;
    await importFile("Geheim", 1);
    const kidId = (await db.select().from(users).where(eq(users.username, "kind")).get())!.id;
    const access = { libraries: [id, 99], maxAge: null, allowUnrated: false, titles: [], watchVideos: false, exportMedia: true };
    expect((await call("PUT", `/api/admin/users/${kidId}/access`, access)).statusCode).toBe(204);
    expect(await shown(kid)).toEqual({});

    expect((await call("POST", `/api/admin/libraries/${id}/media`, { mediaIds: [conan, 999] })).json()).toEqual({ moved: 1 });
    expect(await shown()).toEqual({ Conan: id, Geheim: ANIME });
    expect(await shown(kid)).toEqual({ Conan: id });
    expect((await call("POST", "/api/admin/libraries/99/media", { mediaIds: [conan] })).statusCode).toBe(400);

    await call("POST", `/api/admin/libraries/${MOVIES}/media`, { mediaIds: [conan] });
    expect(await shown(kid)).toEqual({});
  });

  it("lassen sich löschen, ihre Titel ziehen um", async () => {
    const id = await create("Kinder");
    await importFile("Conan", 1);
    expect((await call("DELETE", `/api/admin/libraries/${ANIME}`)).statusCode).toBe(409);
    expect((await call("DELETE", `/api/admin/libraries/${ANIME}?moveTo=${ANIME}`)).statusCode).toBe(400);
    expect((await call("DELETE", `/api/admin/libraries/${ANIME}?moveTo=${id}`)).statusCode).toBe(204);
    // Neue Anime kommen jetzt auch dorthin
    await importFile("Totoro", 1);
    expect(await shown()).toEqual({ Conan: id, Totoro: id });

    for (const empty of [SERIES, MOVIES, BOOKS]) expect((await call("DELETE", `/api/admin/libraries/${empty}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/admin/libraries/${id}`)).statusCode).toBe(409);
    expect((await call("DELETE", `/api/admin/libraries/${ANIME}`)).statusCode).toBe(404);
  });

  it("verwalten nur Admins", async () => {
    for (const [method, url] of [["GET", ""], ["POST", ""], ["PUT", "/1"], ["DELETE", "/1"], ["POST", "/1/media"]] as [Method, string][]) {
      expect((await call(method, `/api/admin/libraries${url}`, method === "GET" ? undefined : { name: "X", mediaIds: [1] }, kid)).statusCode, method + url).toBe(403);
    }
  });
});

describe("Umstellung von Arten auf Bibliotheken", () => {
  it("behält Einteilung und Zugriff", async () => {
    db = await createEmptyDb();
    const folder = config.migrations[db.kind];
    const { entries } = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    const run = async (tag: string) => {
      for (const statement of readFileSync(join(folder, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) await db.run(sql.raw(statement));
    };
    const at = entries.findIndex(({ tag }) => tag.endsWith("_libraries"));
    for (const { tag } of entries.slice(0, at)) await run(tag);

    await db.run(sql`INSERT INTO users (id, username, created_at, updated_at) VALUES (1, 'a', 0, 0)`);
    for (const [title, type] of [["Conan", "anime"], ["Alice", "drama"], ["Buch", "book"]]) {
      await db.run(sql`INSERT INTO media (title, type, created_at) VALUES (${title}, ${type}, 0)`);
    }
    for (const type of ["drama", "movie"]) await db.run(sql`INSERT INTO user_libraries (user_id, type) VALUES (1, ${type})`);
    await db.insert(serverSettings).values({ key: "defaultAccess", value: { libraries: ["anime", "book"], maxAge: 12 } }).run();
    await run(entries[at].tag);

    expect((await db.select().from(media).orderBy(media.id).all()).map((row) => row.libraryId)).toEqual([1, 5, 4]);
    expect(await db.select().from(userLibraries).orderBy(userLibraries.libraryId).all()).toEqual([{ userId: 1, libraryId: 3 }, { userId: 1, libraryId: 5 }]);
    const setting = async () => (await db.select().from(serverSettings).get())!.value;
    expect(await setting()).toEqual({ libraries: [1, 4], maxAge: 12 });
  });
});
