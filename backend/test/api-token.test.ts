import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { apiTokens, learningProgress, lemmaMeanings, lemmas, reviewLogs, users } from "../src/db/schema.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { getAccountStats } from "../src/stats/account-stats.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const STATS = "/api/v1/stats";
const timeZone = "Europe/Berlin";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let marcel: string;
let anna: string;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (method: Method, url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" }));
const create = async (cookie: string) => (await call("POST", "/api/token", cookie, { timeZone })).json().token as string;
const withToken = (token: string, url = STATS, method: Method = "GET") => app.inject({ method, url, headers: { authorization: `Bearer ${token}` } });
const idOf = async (username: string) => (await db.select().from(users).where(eq(users.username, username)).get())!.id;

/** Karte im Trainer. Ohne `dueAt` ist sie neu. */
async function addCard(userId: number, baseForm: string, language: "ja" | "en", dueAt?: Date) {
  const lemma = (await db.insert(lemmas).values({ baseForm, pos: language === "ja" ? "名詞" : "noun", language }).returning().get())!;
  await db.insert(lemmaMeanings).values({ lemmaId: lemma.id, language: "eng", meaning: "x", position: 0 }).run();
  const card = dueAt ? { state: 2, dueAt: dueAt.toISOString(), stability: 1, reps: 1 } : null;
  return (await db
    .insert(learningProgress)
    .values({ userId, lemmaId: lemma.id, status: "learning", card, nextReviewAt: dueAt ?? null })
    .returning()
    .get())!;
}

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }) });
  marcel = await signUp("marcel");
  anna = await signUp("anna");
});
afterEach(() => app.close());

describe("API-Token", () => {
  it("ist am Anfang aus", async () => {
    expect((await call("GET", "/api/token", marcel)).json()).toEqual({ token: null });
    expect((await app.inject({ url: STATS })).statusCode).toBe(401);
    expect((await withToken("wb_falsch")).statusCode).toBe(401);
  });

  it("zeigt das Token nur beim Erzeugen und speichert es nicht im Klartext", async () => {
    const token = await create(marcel);
    expect((await withToken(token)).json()).toMatchObject({ username: "marcel" });
    const state = await call("GET", "/api/token", marcel);
    expect(state.json()).toEqual({ token: { createdAt: expect.any(String) } });
    expect(JSON.stringify([state.json(), await db.select().from(apiTokens).all()])).not.toContain(token);
  });

  it("macht das alte Token beim Neuerzeugen ungültig", async () => {
    const old = await create(marcel);
    const next = await create(marcel);
    expect(next).not.toBe(old);
    expect((await withToken(old)).statusCode).toBe(401);
    expect((await withToken(next)).statusCode).toBe(200);
  });

  it("lässt sich abschalten, ohne andere Konten zu treffen", async () => {
    const [mine, other] = [await create(marcel), await create(anna)];
    expect((await call("DELETE", "/api/token", marcel)).statusCode).toBe(204);
    expect((await withToken(mine)).statusCode).toBe(401);
    expect((await withToken(other)).json()).toMatchObject({ username: "anna" });
  });

  it("öffnet nur die Zahlen, sonst nichts", async () => {
    const token = await create(marcel);
    for (const url of ["/api/settings", "/api/media", "/api/backup", "/api/token", "/api/admin/users"]) {
      expect((await withToken(token, url)).statusCode).toBe(401);
    }
    expect((await withToken(token, "/api/token", "DELETE")).statusCode).toBe(401);
    // In der Adresse gilt es nicht, und die Anmeldung ersetzt es nicht
    expect((await app.inject({ url: `${STATS}?token=${token}` })).statusCode).toBe(401);
    expect((await call("GET", STATS, marcel)).statusCode).toBe(401);
  });

  it("prüft Anmeldung und Zeitzone beim Erzeugen", async () => {
    expect((await call("POST", "/api/token", "", { timeZone })).statusCode).toBe(401);
    expect((await call("POST", "/api/token", marcel, { timeZone: "Mars/Olympus" })).statusCode).toBe(400);
    expect((await call("POST", "/api/token", marcel)).statusCode).toBe(400);
  });

  it("verschwindet mit dem Konto", async () => {
    const token = await create(anna);
    await db.delete(users).where(eq(users.id, await idOf("anna"))).run();
    expect((await withToken(token)).statusCode).toBe(401);
  });
});

describe("Zahlen des Kontos", () => {
  const now = new Date("2027-01-05T12:00:00Z");
  const past = new Date("2027-01-05T08:00:00Z");
  const later = new Date("2027-01-09T08:00:00Z");

  it("zählt Fälliges in der Lernsprache, Wiederholungen über alle Sprachen und nur das eigene Konto", async () => {
    const userId = await idOf("marcel");
    await db.update(users).set({ learningMode: "lemma", nativeLanguage: "de", learningLanguage: "ja" }).where(eq(users.id, userId)).run();
    const ja = await addCard(userId, "犬", "ja", past);
    await addCard(userId, "猫", "ja", later);
    const en = await addCard(userId, "dog", "en", past);
    await addCard(userId, "cat", "en", past);
    await addCard(await idOf("anna"), "鳥", "ja", past);
    const log = (progressId: number, reviewedAt: string, state: number, rating: number) =>
      db.insert(reviewLogs).values({ userId, progressId, rating, state, reviewedAt: new Date(reviewedAt), log: {} }).run();
    await log(ja.id, "2027-01-04T12:00:00Z", 0, 3);
    // 3 Uhr in Berlin gehört noch zum Vortag
    await log(ja.id, "2027-01-05T02:00:00Z", 2, 3);
    await log(ja.id, "2027-01-05T08:00:00Z", 2, 1);
    await log(en.id, "2027-01-05T09:00:00Z", 0, 3);

    const stats = await getAccountStats(db, userId, { timeZone, now });
    expect(stats).toEqual({
      username: "marcel",
      learningLanguage: "ja",
      learningMode: "lemma",
      due: { total: 1, new: 0, learning: 0, review: 1, nextDueAt: past.toISOString() },
      today: { reviews: 2, newWords: 1, remembered: 1 },
      words: { known: 0, learning: 2 },
      streak: { current: 2, longest: 2, learnedToday: true },
      total: { reviews: 4, daysLearned: 2 },
    });

    await db.update(users).set({ learningLanguage: "en" }).where(eq(users.id, userId)).run();
    expect((await getAccountStats(db, userId, { timeZone, now })).due).toMatchObject({ total: 2, review: 2 });
  });

  it("stimmt mit den Zahlen im Trainer überein", async () => {
    const userId = await idOf("marcel");
    await call("PUT", "/api/settings", marcel, { learningMode: "lemma" });
    await addCard(userId, "犬", "ja", past);
    const token = await create(marcel);
    const counts = (await call("GET", "/api/review/counts", marcel)).json();
    const { due } = (await withToken(token)).json();
    expect(due).toMatchObject({ new: counts.new, learning: counts.learning, review: counts.review });
  });
});
