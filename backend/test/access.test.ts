import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTmdbClient } from "../src/artwork/tmdb.js";
import { createBackup } from "../src/backup/create.js";
import { packBackup } from "../src/backup/file.js";
import type { Db } from "../src/db/index.js";
import { jlptWords, learningProgress, media, mediaCovers, mediaUnits, users } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { parseAgeRating, refreshAgeRating } from "../src/media/ratings.js";
import { buildApp } from "../src/server/app.js";
import type { Access } from "../src/users/access.js";
import { ankiNotes } from "../src/anki/export.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { upload } from "./helpers/books.js";
import { createTestDb } from "./helpers/db.js";
import { createFakeJellyfin, EPISODE_ID, SERIES_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let kid: string;
let kidId: number;
/** Freigegeben ab 6, nur hier kommt 猫 vor */
let open: { mediaId: number; mediaUnitId: number };
/** Freigegeben ab 18, nur hier kommt 犬 vor */
let secret: { mediaId: number; mediaUnitId: number };

/** So legt die Migration sie an */
const [ANIME, SERIES, , BOOKS] = [1, 2, 3, 4];

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (method: Method, url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const get = async (url: string, cookie = kid) => (await call("GET", url, cookie)).json();
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" }));
const titles = async (cookie = kid) => ((await get("/api/media", cookie)) as { title: string }[]).map((entry) => entry.title);

const FULL: Access = { libraries: null, maxAge: null, allowUnrated: false, titles: [], watchVideos: false, exportMedia: true };
const allow = async (access: Partial<Access>, id = kidId) =>
  expect((await call("PUT", `/api/admin/users/${id}/access`, admin, { ...FULL, ...access })).statusCode).toBe(204);

async function add(title: string, type: string, sentence: string, ageRating: number | null) {
  const result = await importSubtitles(db, tokenizer, dictionary, {
    content: `1\n00:00:01,000 --> 00:00:02,000\n${sentence}\n`,
    media: { title, type },
    unit: { type: "episode", season: 1, number: 1 },
  });
  await db.update(media).set({ ageRating }).where(eq(media.id, result.mediaId)).run();
  return result;
}

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  const { client } = createFakeJellyfin();
  app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }), jellyfin: client, jellyfinSession: SHARED_SESSION });
  admin = await signUp("marcel");
  kid = await signUp("kind");
  kidId = (await db.select().from(users).where(eq(users.username, "kind")).get())!.id;
  open = await add("Offen", "anime", "猫がいます。", 6);
  secret = await add("Geheim", "series", "犬がいます。", 18);
  await add("Buch", "book", "鳥がいます。", null);
});

describe("Welche Titel sichtbar sind", () => {
  it("ist ohne Einschränkung alles", async () => {
    expect(await titles()).toEqual(["Buch", "Geheim", "Offen"]);
  });

  it("richtet sich nach Bibliothek und Altersfreigabe", async () => {
    await allow({ libraries: [ANIME, BOOKS] });
    expect(await titles()).toEqual(["Buch", "Offen"]);
    await allow({ maxAge: 12 });
    expect(await titles()).toEqual(["Offen"]);
    await allow({ maxAge: 12, allowUnrated: true });
    expect(await titles()).toEqual(["Buch", "Offen"]);
    await allow({ maxAge: 18, libraries: [SERIES] });
    expect(await titles()).toEqual(["Geheim"]);
    await allow({ libraries: [] });
    expect(await titles()).toEqual([]);
  });

  it("lässt einzelne Titel vorgehen", async () => {
    await allow({ libraries: [], maxAge: 0, titles: [{ mediaId: secret.mediaId, allowed: true }] });
    expect(await titles()).toEqual(["Geheim"]);
    await allow({ titles: [{ mediaId: secret.mediaId, allowed: false }, { mediaId: 9999, allowed: true }] });
    expect(await titles()).toEqual(["Buch", "Offen"]);
    const [, entry] = await get("/api/admin/users", admin);
    expect(entry.access).toEqual({ ...FULL, titles: [{ mediaId: secret.mediaId, allowed: false }], visibleTitles: 2 });
  });

  it("schränkt Admins nie ein", async () => {
    await allow({ libraries: [] });
    await call("PATCH", `/api/admin/users/${kidId}`, admin, { isAdmin: true });
    expect(await titles()).toHaveLength(3);
    await call("PATCH", `/api/admin/users/${kidId}`, admin, { isAdmin: false });
    expect(await titles()).toEqual([]);
  });

  it("darf nur ein Admin ändern", async () => {
    for (const [method, url] of [
      ["PUT", `/api/admin/users/${kidId}/access`],
      ["GET", "/api/admin/default-access"],
      ["PUT", "/api/admin/default-access"],
      ["GET", "/api/admin/titles"],
      ["PUT", `/api/admin/titles/${secret.mediaId}/age-rating`],
      ["POST", "/api/admin/titles/age-ratings"],
    ] as [Method, string][]) {
      expect((await call(method, url, kid, method === "GET" ? undefined : FULL)).statusCode, url).toBe(403);
    }
    expect((await call("PUT", "/api/admin/users/9999/access", admin, FULL)).statusCode).toBe(404);
    expect((await call("PUT", `/api/admin/users/${kidId}/access`, admin, { ...FULL, maxAge: -1 })).statusCode).toBe(400);
  });
});

describe("Ein gesperrter Titel", () => {
  let line: number;
  let dog: number;

  beforeEach(async () => {
    await call("PUT", `/api/media/${secret.mediaId}/study`, kid);
    await call("PUT", `/api/media/${open.mediaId}/study`, kid);
    await db.update(mediaUnits).set({ jellyfinItemId: EPISODE_ID }).where(eq(mediaUnits.id, secret.mediaUnitId)).run();
    await db.update(media).set({ jellyfinItemId: SERIES_ID }).where(eq(media.id, secret.mediaId)).run();
    await db.insert(mediaCovers).values({ mediaId: secret.mediaId, contentType: "image/png", data: "AAAA" }).run();
    await call("PUT", "/api/settings", kid, { learningMode: "lemma" });
    const items = (await get(`/api/media-units/${secret.mediaUnitId}/vocabulary`)).items as { id: number; text: string; firstSubtitleId: number }[];
    ({ id: dog, firstSubtitleId: line } = items.find((item) => item.text === "犬")!);
  });

  const routes = (): [Method, string][] => [
    ["GET", `/api/media/${secret.mediaId}`],
    ["PUT", `/api/media/${secret.mediaId}/study`],
    ["GET", `/api/media/${secret.mediaId}/cover`],
    ["GET", `/api/media-units/${secret.mediaUnitId}`],
    ["PUT", `/api/media-units/${secret.mediaUnitId}/study`],
    ["GET", `/api/media-units/${secret.mediaUnitId}/vocabulary`],
    ["GET", `/api/media-units/${secret.mediaUnitId}/comprehension`],
    ["GET", `/api/media-units/${secret.mediaUnitId}/vocabulary/lemma/${dog}/occurrences`],
    ["GET", `/api/subtitles/${line}/context`],
    ["GET", `/api/words/${dog}/scene`],
    ["GET", `/api/jellyfin/items/${EPISODE_ID}/image`],
    ["GET", `/api/jellyfin/items/${SERIES_ID}/image`],
    ["POST", `/api/jellyfin/scenes/${line}`],
    ["GET", `/api/review/next?mediaUnitId=${secret.mediaUnitId}&prepare=true`],
    ["GET", `/api/review/counts?mediaId=${secret.mediaId}`],
  ];

  it("ist über keine Adresse erreichbar", async () => {
    // Vorher gibt es alles davon, sonst sagte ein 404 nichts aus
    for (const [method, url] of routes()) expect((await call(method, url, kid)).statusCode, url).toBeLessThan(300);
    await allow({ maxAge: 12 });
    for (const [method, url] of routes()) expect((await call(method, url, kid)).statusCode, url).toBe(404);
  });

  it("zählt nirgends mit und liefert keine Sätze", async () => {
    const before = await get("/api/progress");
    const upNext = async () => ((await get("/api/up-next")) as { title: string }[]).map((entry) => entry.title);
    expect(await upNext()).toContain("Geheim");
    expect((await get(`/api/words/${dog}/places`)).total).toBe(1);
    await allow({ maxAge: 12 });
    expect((await get("/api/progress")).total).toBeLessThan(before.total);
    expect(await upNext()).not.toContain("Geheim");
    expect(await get(`/api/words/${dog}/places`)).toEqual({ total: 0, places: [] });
  });

  it("bringt keine neuen Karten, bis er wieder erlaubt ist", async () => {
    const cards = async () => {
      const { counts, card } = await get("/api/review/next");
      return { new: counts.new as number, source: card?.examples[0]?.source as string | undefined };
    };
    const all = await cards();
    await allow({ libraries: [SERIES] });
    expect((await cards()).source).toMatch(/^Geheim/);
    await allow({ libraries: [ANIME] });
    const some = await cards();
    expect(some.source).toMatch(/^Offen/);
    expect(some.new).toBeLessThan(all.new);
    await allow({ libraries: [] });
    expect(await cards()).toEqual({ new: 0, source: undefined });
    await allow({});
    expect((await cards()).new).toBe(all.new);
  });

  it("nimmt begonnene Karten nicht weg, zeigt aber keinen Satz mehr daraus", async () => {
    const progress = (await db.select().from(learningProgress).where(eq(learningProgress.lemmaId, dog)).get())!;
    await call("POST", `/api/review/${progress.id}`, kid, { rating: "again" });
    await allow({ libraries: [] });
    await db.update(learningProgress).set({ nextReviewAt: new Date(0) }).where(eq(learningProgress.id, progress.id)).run();
    const { card } = await get("/api/review/next");
    expect(card).toMatchObject({ text: "犬", examples: [], sceneCount: 0 });
    const notes = await ankiNotes(db, tokenizer, kidId, { mode: "lemma", words: "started", dayStart: new Date() });
    expect(notes.map((note) => note.fields.Source)).toEqual([""]);
  });

  it("verrät seinen Namen nicht über Vokabellisten und kommt nicht über ein Backup zurück", async () => {
    const backup = await createBackup(db, kidId);
    await allow({ maxAge: 12 });
    const { id } = (await call("POST", "/api/lists", kid, { name: "Liste", description: "", author: "" })).json();
    await call("POST", `/api/lists/${id}/words`, kid, { kind: "lemma", ids: [dog], mediaUnitId: secret.mediaUnitId });
    const list = await get(`/api/lists/${id}`);
    expect(list.items).toMatchObject([{ text: "犬", source: null, occurrenceCount: 0 }]);

    const { payload, headers } = upload({}, { name: "backup.gz", data: await packBackup(backup) });
    const restored = await app.inject({ method: "POST", url: "/api/backup/restore?mode=replace", payload, headers: { ...headers, cookie: kid, origin: ORIGIN } });
    expect(restored.json().missingMedia).toEqual(["Geheim"]);
  });
});

describe("Neue Konten", () => {
  it("beginnen mit dem Standardzugriff, bestehende behalten ihren", async () => {
    const access = { ...FULL, libraries: [ANIME], maxAge: 12, watchVideos: true, exportMedia: false };
    expect((await call("PUT", "/api/admin/default-access", admin, access)).json()).toEqual(access);
    const registered = await signUp("neu");
    expect(await titles(registered)).toEqual(["Offen"]);
    expect((await call("POST", "/api/admin/users", admin, { username: "angelegt", password: "geheim123" })).statusCode).toBe(201);
    const list = (await get("/api/admin/users", admin)) as { username: string; access: Access; lastLoginAt: string | null }[];
    expect(list.map((user) => [user.username, user.access.maxAge, user.access.watchVideos, user.access.exportMedia, user.lastLoginAt !== null])).toEqual([
      ["marcel", null, false, true, true],
      ["kind", null, false, true, true],
      ["neu", 12, true, false, true],
      ["angelegt", 12, true, false, false],
    ]);
  });
});

describe("Altersfreigaben", () => {
  it.each([
    ["FSK-16", 16], ["DE-12", 12], ["TV-14", 14], ["US-TV-MA", 17], ["TV-Y7", 7], ["PG-13", 13], ["PG", 10], ["R", 17], ["R15+", 15],
    ["R18+", 18], ["12A", 12], ["GB-U", 0], ["0", 0], ["NR", null], ["Unrated", null], ["", null], [null, null],
  ])("liest %s", (rating, age) => expect(parseAgeRating(rating)).toBe(age));

  const ratingOf = async (id: number) => (await db.select().from(media).where(eq(media.id, id)).get())!.ageRating;

  it("kommen beim Import aus Jellyfin", async () => {
    const { mediaId } = (await call("POST", "/api/jellyfin/import", admin, { itemId: EPISODE_ID })).json();
    expect(await db.select().from(media).where(eq(media.id, mediaId)).get()).toMatchObject({ ageRating: 12, ageRatingSource: "jellyfin" });
  });

  it("von Hand gesetzte überschreibt keine Quelle", async () => {
    await db.update(media).set({ jellyfinItemId: SERIES_ID }).where(eq(media.id, secret.mediaId)).run();
    await call("PUT", `/api/admin/titles/${secret.mediaId}/age-rating`, admin, { ageRating: 16 });
    expect((await call("POST", "/api/admin/titles/age-ratings", admin)).json().changed).toBe(0);
    expect(await ratingOf(secret.mediaId)).toBe(16);
    await call("PUT", `/api/admin/titles/${secret.mediaId}/age-rating`, admin, { ageRating: null });
    expect(await ratingOf(secret.mediaId)).toBe(12);
  });

  it("kommen ohne Jellyfin von TMDB, das eigene Land zuerst", async () => {
    const tmdb = (language: string) =>
      createTmdbClient("key", {
        language,
        fetch: (async (url: string) =>
          url.includes("/content_ratings")
            ? Response.json({ results: [{ iso_3166_1: "BR", rating: "10" }, { iso_3166_1: "US", rating: "TV-14" }, { iso_3166_1: "DE", rating: "12" }] })
            : Response.json({ results: [{ id: 7, name: "Offen" }] })) as typeof fetch,
      });
    const sources = { jellyfin: null, jellyfinSession: null };
    expect(await refreshAgeRating(db, { ...sources, tmdb: tmdb("de-DE") }, open.mediaId)).toBe(true);
    expect(await ratingOf(open.mediaId)).toBe(12);
    await refreshAgeRating(db, { ...sources, tmdb: tmdb("en-US") }, open.mediaId);
    expect(await ratingOf(open.mediaId)).toBe(14);
  });
});

describe("Videos im JLPT-Modus", () => {
  it("kommen aus allem, was freigegeben ist, und nie aus anderem", async () => {
    // 猫 kommt auch im gesperrten Titel vor, beide haben ein Video, keinen davon lernt das Kind
    const hidden = await add("Auch geheim", "anime", "猫だ。", 18);
    for (const { mediaUnitId } of [open, hidden]) {
      await db.update(mediaUnits).set({ jellyfinItemId: `item-${mediaUnitId}` }).where(eq(mediaUnits.id, mediaUnitId)).run();
    }
    await db.delete(jlptWords).run();
    await db.insert(jlptWords).values(["猫", "犬"].map((word) => ({ jmdictId: word, level: 5, kanji: word, kana: word }))).run();
    await allow({ maxAge: 12 });

    const { card, counts } = await get("/api/review/next?jlpt=5");
    expect(card).toMatchObject({ text: "猫", sceneCount: 1, examples: [{ mediaUnitId: open.mediaUnitId, jellyfinItemId: `item-${open.mediaUnitId}` }] });
    expect(card.examples).toHaveLength(1);
    expect(counts).toMatchObject({ new: 1, newLater: 0 });
    const scene = (previous: number) => call("GET", `/api/review/${card.progressId}/scene?jlpt=5&previous=${previous}`, kid);
    expect((await scene(card.examples[0].subtitleId)).statusCode).toBe(404);

    // Freigegeben kommt die zweite Szene dazu, außerhalb des JLPT-Modus aber keine
    await allow({});
    expect((await scene(card.examples[0].subtitleId)).json()).toMatchObject({ mediaUnitId: hidden.mediaUnitId });
    expect((await call("GET", `/api/review/${card.progressId}/scene`, kid)).statusCode).toBe(404);
  });
});
