import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { learningProgress, lemmas, users } from "../src/db/schema.js";
import { createJellyfinClient, type JellyfinClient } from "../src/jellyfin/client.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp, SESSION_COOKIE } from "../src/server/app.js";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;

/** Jellyfin-Attrappe: akzeptiert nur anna / jellypass. */
const fakeJellyfin: JellyfinClient = {
  url: "https://jellyfin.test",
  async authenticate(username, password) {
    return username === "anna" && password === "jellypass"
      ? { userId: "jf-anna-id", userName: "anna", accessToken: "token-anna" }
      : null;
  },
};

const cookieOf = (response: { headers: Record<string, unknown> }) => {
  const header = String(response.headers["set-cookie"] ?? "");
  return header.split(";")[0];
};

async function setup(options: { jellyfin?: JellyfinClient | null; allowRegistration?: boolean } = {}) {
  db = createDb(":memory:");
  runMigrations(db);
  app = await buildApp({ db, tokenizer, dictionary: null, jellyfin: fakeJellyfin, ...options });
}

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(() => setup());

describe("Passwörter", () => {
  it("hasht mit scrypt und prüft korrekt", async () => {
    const hash = await hashPassword("geheim123");
    expect(hash).toMatch(/^scrypt\$/);
    expect(await verifyPassword("geheim123", hash)).toBe(true);
    expect(await verifyPassword("falsch", hash)).toBe(false);
  });
});

describe("Lokale Konten", () => {
  it("sperrt die API ohne Anmeldung", async () => {
    expect((await app.inject("/api/media")).statusCode).toBe(401);
    expect((await app.inject("/api/health")).statusCode).toBe(200);
  });

  it("registriert, meldet an und ab", async () => {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "marcel", password: "geheim123" },
    });
    expect(registered.statusCode).toBe(201);
    expect(registered.json()).toMatchObject({ username: "marcel", hasPassword: true, jellyfinLinked: false });
    expect(String(registered.headers["set-cookie"])).toContain("HttpOnly");

    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "marcel", password: "falsch123" },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "marcel", password: "geheim123" },
    });
    expect(ok.statusCode).toBe(200);
    const cookie = cookieOf(ok);
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);

    expect((await app.inject({ url: "/api/auth/me", headers: { cookie } })).json().username).toBe("marcel");
    expect((await app.inject({ url: "/api/media", headers: { cookie } })).statusCode).toBe(200);

    await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie } });
    expect((await app.inject({ url: "/api/media", headers: { cookie } })).statusCode).toBe(401);
  });

  it("prüft Benutzername, Passwortlänge und Dubletten", async () => {
    const post = (username: string, password: string) =>
      app.inject({ method: "POST", url: "/api/auth/register", payload: { username, password } });
    expect((await post("a", "geheim123")).statusCode).toBe(400);
    expect((await post("marcel", "kurz")).statusCode).toBe(400);
    expect((await post("marcel", "geheim123")).statusCode).toBe(201);
    expect((await post("marcel", "geheim123")).statusCode).toBe(409);
  });

  it("übernimmt beim ersten Konto den alten Standardnutzer samt Lernstand", async () => {
    const [legacy] = db.insert(users).values({ username: "default", passwordHash: "" }).returning().all();
    const [lemma] = db.insert(lemmas).values({ baseForm: "猫", pos: "NOUN" }).returning().all();
    db.insert(learningProgress).values({ userId: legacy.id, lemmaId: lemma.id, status: "known" }).run();

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "marcel", password: "geheim123" },
    });
    expect(response.json().id).toBe(legacy.id);
    expect(db.select().from(learningProgress).all()).toHaveLength(1);
  });

  it("lässt sich die Registrierung abschalten", async () => {
    await setup({ allowRegistration: false });
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "marcel", password: "geheim123" },
    });
    expect(response.statusCode).toBe(403);
    expect((await app.inject("/api/auth/config")).json()).toMatchObject({ registration: false });
  });
});

describe("Jellyfin (optional)", () => {
  it("meldet die Konfiguration", async () => {
    expect((await app.inject("/api/auth/config")).json()).toEqual({
      registration: true,
      jellyfin: { url: "https://jellyfin.test" },
    });
    await setup({ jellyfin: null });
    expect((await app.inject("/api/auth/config")).json().jellyfin).toBeNull();
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/jellyfin",
      payload: { username: "anna", password: "jellypass" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("legt beim ersten Jellyfin-Login ein Konto an und nutzt es danach wieder", async () => {
    const login = () =>
      app.inject({ method: "POST", url: "/api/auth/jellyfin", payload: { username: "anna", password: "jellypass" } });

    const first = await login();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ displayName: "anna", hasPassword: false, jellyfinLinked: true });

    const second = await login();
    expect(second.json().id).toBe(first.json().id);
    expect(db.select().from(users).all()).toHaveLength(1);

    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/jellyfin",
      payload: { username: "anna", password: "falsch" },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("verknüpft ein lokales Konto mit Jellyfin und löst es wieder", async () => {
    const registered = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "marcel", password: "geheim123" },
    });
    const cookie = cookieOf(registered);

    const linked = await app.inject({
      method: "POST",
      url: "/api/auth/jellyfin/link",
      headers: { cookie },
      payload: { username: "anna", password: "jellypass" },
    });
    expect(linked.json()).toMatchObject({ username: "marcel", jellyfinLinked: true });

    // Jellyfin-Login landet jetzt im verknüpften Konto
    const viaJellyfin = await app.inject({
      method: "POST",
      url: "/api/auth/jellyfin",
      payload: { username: "anna", password: "jellypass" },
    });
    expect(viaJellyfin.json().username).toBe("marcel");

    const unlinked = await app.inject({ method: "DELETE", url: "/api/auth/jellyfin/link", headers: { cookie } });
    expect(unlinked.json().jellyfinLinked).toBe(false);
  });

  it("verhindert, dass sich ein Nur-Jellyfin-Konto aussperrt, und erlaubt ein Passwort", async () => {
    const cookie = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/jellyfin", payload: { username: "anna", password: "jellypass" } }),
    );
    expect((await app.inject({ method: "DELETE", url: "/api/auth/jellyfin/link", headers: { cookie } })).statusCode).toBe(400);

    const withPassword = await app.inject({
      method: "PUT",
      url: "/api/auth/password",
      headers: { cookie },
      payload: { newPassword: "eigenes123" },
    });
    expect(withPassword.json().hasPassword).toBe(true);
    expect((await app.inject({ method: "DELETE", url: "/api/auth/jellyfin/link", headers: { cookie } })).statusCode).toBe(200);
  });
});

describe("Jellyfin-Client", () => {
  it("ruft AuthenticateByName mit dem richtigen Header auf", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = createJellyfinClient("https://jf.example/", {
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ User: { Id: "u1", Name: "Anna" }, AccessToken: "t1" }), { status: 200 });
      }) as typeof fetch,
    });

    expect(await client.authenticate("anna", "pw")).toEqual({ userId: "u1", userName: "Anna", accessToken: "t1" });
    expect(calls[0].url).toBe("https://jf.example/Users/AuthenticateByName");
    expect(String((calls[0].init.headers as Record<string, string>).Authorization)).toMatch(/^MediaBrowser Client="Watchabulary"/);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ Username: "anna", Pw: "pw" });
  });

  it("liefert null bei 401", async () => {
    const client = createJellyfinClient("https://jf.example", {
      fetch: (async () => new Response("", { status: 401 })) as unknown as typeof fetch,
    });
    expect(await client.authenticate("anna", "falsch")).toBeNull();
  });
});
