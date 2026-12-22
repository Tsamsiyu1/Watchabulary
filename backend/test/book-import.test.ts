import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createBookOrbitClient } from "../src/bookorbit/client.js";
import type { Db } from "../src/db/index.js";
import { learningProgress, media, mediaCovers, mediaUnits, studies, subtitles, users } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import { startStudy } from "../src/study/studies.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { CHAPTERS, epub, PNG, upload } from "./helpers/books.js";
import { createTestDb } from "./helpers/db.js";

const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: `meaning of ${baseForm}` }] }),
};

const KEY = "bok_good";
const URL_ = "https://books.test";
/** Was der falsche BookOrbit-Server gefragt wurde */
let requests: { method: string; path: string; body: unknown; key: string | null }[] = [];
let permissions = ["library_download"];

/** Antwortet wie BookOrbit: Autoren sind in Listen Namen, bei einem einzelnen Buch Objekte. */
const bookorbit = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.host === "moved.test") return new Response(null, { status: 301, headers: { location: "https://books.test/" } });
  if (url.host === "website.test") return new Response("<html></html>", { headers: { "content-type": "text/html" } });
  if (url.host !== "books.test") throw new Error("getaddrinfo ENOTFOUND");
  const key = new Headers(init?.headers).get("x-api-key");
  const path = url.pathname.replace(/^\/api\/v1/, "");
  requests.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : null, key });
  if (key !== KEY) return Response.json({ message: "Unauthorized" }, { status: 401 });
  const files = [
    { id: 70, format: "m4b", role: "content", sizeBytes: 1 },
    { id: 71, format: "mobi", role: "content", sizeBytes: 2 },
    { id: 72, format: "epub", role: "content", sizeBytes: 3 },
  ];
  const book = { id: 7, title: "BookOrbit-Titel", seriesName: "Reihe", seriesIndex: "2", files };
  if (path === "/auth/me") return Response.json({ id: 1, isSuperuser: false, permissions });
  if (path === "/books/query") return Response.json({ items: [{ ...book, authors: ["村上"], hasCover: true }], total: 1, page: 0, size: 30 });
  if (path === "/books/7") return Response.json({ ...book, authors: [{ id: 1, name: "村上", sortName: null }] });
  if (path === "/books/8") return Response.json({ id: 8, title: "Nur Hörbuch", authors: [], files: files.slice(0, 1) });
  if (path === "/books/7/thumbnail") return new Response(PNG);
  if (path === "/books/files/72/download") return permissions.length ? new Response(Buffer.from(epub())) : Response.json({}, { status: 403 });
  return Response.json({ message: "Not found" }, { status: 404 });
}) as typeof fetch;

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let user: string;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  requests = [];
  permissions = ["library_download"];
  db = await createTestDb();
  const settings = await createServerSettings(db, { fetch: bookorbit });
  app = await buildApp({
    db,
    tokenizer,
    dictionary,
    settings,
    auth: testAuth({ db }),
    get bookorbit() {
      return settings.bookorbit;
    },
  });
  const signUp = async (username: string) =>
    cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
  admin = await signUp("marcel");
  user = await signUp("anna");
  return () => app.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = admin) => app.inject({ method, url, payload, headers: { cookie } });
const send = (data: Uint8Array, fields: Record<string, string> = {}, cookie = admin) => {
  const body = upload(fields, { name: "Mein Buch.epub", data });
  return app.inject({ method: "POST", url: "/api/books/import", payload: body.payload, headers: { ...body.headers, cookie } });
};
const connect = () => call("PUT", "/api/admin/settings", { bookorbitUrl: `${URL_}/`, bookorbitApiKey: KEY });

describe("Bücher importieren", () => {
  it("legt ein Buch mit Kapiteln, Sätzen und Titelbild an", async () => {
    const response = await send(epub({ cover: PNG }));
    expect(response.statusCode).toBe(201);
    const { mediaId, ...result } = response.json();
    expect(result).toMatchObject({ title: "テストの本", chapterCount: 2 });

    const entry = (await call("GET", `/api/media/${mediaId}`, undefined, user)).json();
    expect(entry).toMatchObject({ type: "book", author: "テスト作家", artwork: { backdropUrl: null } });
    expect(entry.units).toMatchObject([
      { type: "chapter", season: null, number: 1, title: "第一章" },
      { type: "chapter", season: null, number: 2, title: "第二章" },
    ]);
    const lines = await db.select().from(subtitles).where(eq(subtitles.mediaUnitId, entry.units[1].id)).all();
    expect(lines.map((line) => line.text)).not.toContain("Copyright 2026");
    expect(lines.every((line, index) => line.startTime === index + 1 && line.endTime === index + 1)).toBe(true);

    const cover = await call("GET", entry.artwork.posterUrl, undefined, user);
    expect(cover.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff" });
    expect(cover.rawPayload.equals(Buffer.from(PNG))).toBe(true);
    expect((await app.inject(entry.artwork.posterUrl)).statusCode).toBe(401);
  });

  it("importiert MOBI und nimmt einen eigenen Titel", async () => {
    const data = readFileSync(new URL("fixtures/library-hybrid.mobi", import.meta.url));
    expect((await send(data, { title: "Eigener Titel" })).json()).toMatchObject({ title: "Eigener Titel", chapterCount: 3, sentenceCount: 18 });
  });

  it("ersetzt ein Buch nur auf Wunsch und behält ID und gelernte Kapitel", async () => {
    const { mediaId } = (await send(epub({ cover: PNG }))).json();
    const chapter = async (number: number) =>
      (await db.select({ id: mediaUnits.id }).from(mediaUnits).where(sql`${mediaUnits.mediaId} = ${mediaId} AND ${mediaUnits.number} = ${number}`).get())!.id;
    const userId = (await db.select({ id: users.id }).from(users).where(eq(users.username, "anna")).get())!.id;
    await startStudy(db, userId, { mediaUnitId: await chapter(2) });

    const conflict = await send(epub());
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "“テストの本” has already been imported", mediaId });

    const longer: [string, string][] = [CHAPTERS[0], ["第二章", `${CHAPTERS[1][1]}<p>新しい電車に乗りました。</p>`]];
    expect((await send(epub({ chapters: longer }), { replace: "true" })).json()).toMatchObject({ mediaId });
    const kept = await db.select().from(studies).all();
    expect(kept).toMatchObject([{ userId, kind: "episode", mediaUnitId: await chapter(2) }]);
    // Das neue Wort ist gleich im Trainer
    const words = await db.rows<{ surface: string }>(sql`SELECT f.surface FROM learning_progress p JOIN word_forms f ON f.id = p.form_id WHERE p.user_id = ${userId}`);
    expect(words.map((word) => word.surface)).toContain("電車");
    // Die neue Datei hat kein Titelbild
    expect(await db.select().from(mediaCovers).all()).toEqual([]);
  });

  it("nennt den Grund, wenn sich eine Datei nicht importieren lässt", async () => {
    const english = await send(epub({ chapters: [["One", "<p>It was a dark night.</p>"]] }));
    expect([english.statusCode, english.json().error]).toEqual([422, "This book contains no Japanese text"]);
    // Nur Kanji: chinesisch
    expect((await send(epub({ chapters: [["一", "<p>我們昨天去了圖書館看書。</p>"]] }))).statusCode).toBe(422);
    expect((await send(Buffer.from("kaputt"))).json().error).toMatch(/Only EPUB and MOBI/);
    expect(await db.select().from(media).all()).toEqual([]);
  });

  it("ist nur für Admins, auch das Löschen", async () => {
    expect((await send(epub(), {}, user)).statusCode).toBe(403);
    const { mediaId } = (await send(epub())).json();
    for (const [method, url] of [["DELETE", `/api/media/${mediaId}`], ["GET", "/api/bookorbit/books"], ["GET", "/api/bookorbit/books/7/cover"], ["POST", "/api/bookorbit/import"]] as const) {
      expect((await call(method, url, method === "POST" ? { bookId: 7 } : undefined, user)).statusCode).toBe(403);
    }
    expect((await call("DELETE", `/api/media/${mediaId}`)).statusCode).toBe(204);
    expect(await db.select().from(subtitles).all()).toEqual([]);
    expect((await call("DELETE", `/api/media/${mediaId}`)).statusCode).toBe(404);
  });

  it("nimmt für Kapitel keine Untertitel an", async () => {
    const { mediaId } = (await send(epub())).json();
    const [unit] = (await call("GET", `/api/media/${mediaId}`)).json().units;
    const file = upload({}, { name: "a.srt", data: Buffer.from("1\n00:00:01,000 --> 00:00:02,000\n猫です。\n") });
    const response = await app.inject({ method: "PUT", url: `/api/media-units/${unit.id}/subtitles`, payload: file.payload, headers: { ...file.headers, cookie: admin } });
    expect(response.json()).toEqual({ error: "Books have no subtitles" });
  });
});

describe("Lernen mit Büchern", () => {
  it("zeigt den Satz aus dem Buch mit Kapitel als Quelle, auch wenn es zum Wort ein Video gibt", async () => {
    const { mediaId: bookId } = (await send(epub())).json();
    const video = await importSubtitles(db, tokenizer, dictionary, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n猫です。\n",
      media: { title: "Serie", type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    });
    await db.update(mediaUnits).set({ jellyfinItemId: "a".repeat(32) }).where(eq(mediaUnits.id, video.mediaUnitId)).run();
    const userId = (await db.select({ id: users.id }).from(users).where(eq(users.username, "marcel")).get())!.id;
    await startStudy(db, userId, { mediaId: bookId });
    await startStudy(db, userId, { mediaId: video.mediaId });

    // Nur 猫 kommt an die Reihe
    const cat = await db.rows<{ id: number }>(sql`SELECT p.id FROM learning_progress p JOIN word_forms f ON f.id = p.form_id WHERE p.user_id = ${userId} AND f.surface = '猫'`);
    const scope = { mode: "form" as const, dayStart: new Date(), mediaId: bookId, cards: cat.map((row) => row.id) };
    const card = await getNextCard(db, userId, scope);
    expect(card?.examples[0]).toMatchObject({ unitType: "chapter", jellyfinItemId: null, source: "テストの本 · 第一章", startTime: 3 });
    expect(card?.sceneCount).toBe(1);

    // Ohne Einschränkung wechseln sich Buch und Video bei den Wiederholungen ab
    const seen = new Set<string>();
    for (let year = 2027; year < 2037; year++) {
      const now = new Date(Date.UTC(year, 0, 1));
      await answerCard(db, userId, cat[0].id, ratings.hard, now);
      const card = (await db.select().from(learningProgress).where(eq(learningProgress.id, cat[0].id)).get())!;
      const next = await getNextCard(db, userId, { mode: "form", dayStart: now, now: card.nextReviewAt! });
      expect(next?.progressId).toBe(cat[0].id);
      seen.add(next!.examples[0].unitType);
    }
    expect([...seen].sort()).toEqual(["chapter", "episode"]);
  });

  it("zeigt im Kontext die Sätze daneben und merkt sich das Kapitel in Vokabellisten", async () => {
    const { mediaId } = (await send(epub())).json();
    const unit = (await call("GET", `/api/media/${mediaId}`)).json().units[1];
    const lines = await db.select().from(subtitles).where(eq(subtitles.mediaUnitId, unit.id)).all();
    const context = (await call("GET", `/api/subtitles/${lines[0].id}/context`)).json();
    expect(context.map((line: { text: string }) => line.text)).toEqual(lines.slice(0, 3).map((line) => line.text));

    const { items, mode } = (await call("GET", `/api/media-units/${unit.id}/vocabulary`)).json();
    const { id } = (await call("POST", "/api/lists", { name: "Meine" })).json();
    await call("POST", `/api/lists/${id}/words`, { kind: mode, ids: [items[0].id], mediaUnitId: unit.id });
    expect((await call("GET", `/api/lists/${id}`)).json().items[0].source).toEqual({ title: "テストの本 · 第二章", season: null, episode: null });
  });
});

describe("BookOrbit", () => {
  it("prüft Adresse und Schlüssel und gibt den Schlüssel nicht heraus", async () => {
    const put = (payload: object) => call("PUT", "/api/admin/settings", payload);
    const error = async (payload: object) => (await put(payload)).json().error;
    expect(await error({ bookorbitUrl: URL_ })).toBe("Enter the BookOrbit URL and an API key");
    expect(await error({ bookorbitUrl: URL_, bookorbitApiKey: "bok_wrong" })).toMatch(/rejected the API key/);
    expect(await error({ bookorbitUrl: "https://weg.test", bookorbitApiKey: KEY })).toMatch(/unreachable/);
    expect(await error({ bookorbitUrl: "https://website.test", bookorbitApiKey: KEY })).toBe("No BookOrbit server found at https://website.test");
    // Der Schlüssel soll nicht mit umgeleitet werden
    expect(await error({ bookorbitUrl: "https://moved.test", bookorbitApiKey: KEY })).toMatch(/redirects to https:\/\/books\.test/);
    permissions = [];
    expect(await error({ bookorbitUrl: URL_, bookorbitApiKey: KEY })).toMatch(/may not download books/);
    permissions = ["library_download"];

    const saved = await connect();
    expect(saved.json()).toMatchObject({ bookorbitUrl: URL_, bookorbitConfigured: true });
    expect(saved.body).not.toContain(KEY);
    expect((await call("GET", "/api/features")).json().bookorbit).toBe(true);

    // Andere Adresse: Der gespeicherte Schlüssel geht nicht dorthin
    requests = [];
    expect(await error({ bookorbitUrl: "https://books.test:8443" })).toBe("Enter the BookOrbit URL and an API key");
    expect(requests).toEqual([]);
    expect((await put({ bookorbitUrl: null, bookorbitApiKey: null })).json()).toMatchObject({ bookorbitUrl: null, bookorbitConfigured: false });
  });

  it("sucht Bücher und zeigt nur lesbare Formate", async () => {
    await connect();
    const response = await call("GET", "/api/bookorbit/books?search=%20neko%20&page=1");
    expect(response.json()).toEqual({
      total: 1,
      books: [
        {
          id: 7, title: "BookOrbit-Titel", authors: ["村上"], series: "Reihe", seriesIndex: "2", hasCover: true, mediaId: null,
          files: [{ id: 72, format: "epub", sizeBytes: 3 }, { id: 71, format: "mobi", sizeBytes: 2 }],
        },
      ],
    });
    expect(requests.at(-1)).toMatchObject({ method: "POST", path: "/books/query", key: KEY, body: { q: "neko", pagination: { page: 1, size: 30 } } });
    expect((await call("GET", "/api/bookorbit/books/7/cover")).headers["content-type"]).toBe("image/png");
  });

  it("importiert das EPUB mit Titel, Autor und Titelbild aus BookOrbit", async () => {
    await connect();
    const response = await call("POST", "/api/bookorbit/import", { bookId: 7 });
    expect(response.statusCode).toBe(201);
    const { mediaId } = response.json();
    expect((await call("GET", `/api/media/${mediaId}`)).json()).toMatchObject({ title: "BookOrbit-Titel", author: "村上", artwork: { posterUrl: expect.stringContaining("/cover?v=") } });
    expect((await call("GET", "/api/bookorbit/books")).json().books[0].mediaId).toBe(mediaId);

    // Schon da: gar nicht erst herunterladen
    requests = [];
    expect((await call("POST", "/api/bookorbit/import", { bookId: 7 })).json()).toMatchObject({ mediaId });
    expect(requests.some((request) => request.path.includes("download"))).toBe(false);
    expect((await call("POST", "/api/bookorbit/import", { bookId: 7, replace: true })).json()).toMatchObject({ mediaId });
  });

  it("meldet, was nicht geht", async () => {
    expect((await call("GET", "/api/bookorbit/books")).json()).toEqual({ error: "BookOrbit is not set up" });
    await connect();
    expect((await call("POST", "/api/bookorbit/import", { bookId: 8 })).json().error).toMatch(/no EPUB or MOBI/);
    expect((await call("POST", "/api/bookorbit/import", { bookId: 9 })).statusCode).toBe(404);
    permissions = [];
    expect((await call("POST", "/api/bookorbit/import", { bookId: 7 })).json().error).toMatch(/may not download/);
    const client = createBookOrbitClient({ url: URL_, apiKey: KEY, fetch: bookorbit });
    permissions = ["library_download"];
    await expect(client.download(72, 10)).rejects.toThrow("too large");
  });
});
