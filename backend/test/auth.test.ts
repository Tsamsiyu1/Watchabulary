import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { accounts, learningProgress, lemmas, users } from "../src/db/schema.js";
import { createJellyfinClient, type JellyfinClient } from "../src/jellyfin/client.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createFakeJellyfin } from "./helpers/fake-jellyfin.js";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;

const fakeJellyfin = createFakeJellyfin().client;

async function setup(options: { jellyfin?: JellyfinClient | null; allowRegistration?: boolean } = {}) {
  db = await createTestDb();
  const auth = testAuth({ db, jellyfin: fakeJellyfin, ...options });
  app = await buildApp({ db, tokenizer, dictionary: null, auth });
}

const post = (url: string, payload: object, cookie?: string) =>
  app.inject({ method: "POST", url, payload, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) } });
const get = (url: string, cookie?: string) => app.inject({ url, headers: cookie ? { cookie } : {} });

const signUp = (username: string, password: string) => post("/api/auth/sign-up/email", { username, password });
const jellyfinLogin = (password = "jellypass") => post("/api/auth/sign-in/jellyfin", { username: "anna", password });
const providers = async (cookie: string) =>
  ((await get("/api/auth/list-accounts", cookie)).json() as { providerId: string }[]).map((a) => a.providerId).sort();

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => await setup());

describe("Lokale Konten", () => {
  it("sperrt die API ohne Anmeldung", async () => {
    expect((await get("/api/media")).statusCode).toBe(401);
    expect((await get("/api/health")).statusCode).toBe(200);
  });

  it("registriert, meldet an und ab", async () => {
    const registered = await signUp("Marcel", "geheim123");
    expect(registered.statusCode).toBe(200);
    expect(registered.json().user).toMatchObject({ username: "marcel", displayUsername: "Marcel", email: "marcel@users.invalid" });
    expect(String(registered.headers["set-cookie"])).toContain("HttpOnly");

    expect((await post("/api/auth/sign-in/username", { username: "marcel", password: "falsch123" })).statusCode).toBe(401);

    const ok = await post("/api/auth/sign-in/username", { username: "marcel", password: "geheim123" });
    expect(ok.statusCode).toBe(200);
    const cookie = cookieOf(ok);
    expect(cookie).toMatch(/^wb\.session_token=/);

    expect((await get("/api/auth/get-session", cookie)).json().user.username).toBe("marcel");
    expect((await get("/api/media", cookie)).statusCode).toBe(200);

    expect((await post("/api/auth/sign-out", {}, cookie)).statusCode).toBe(200);
    expect((await get("/api/media", cookie)).statusCode).toBe(401);
  });

  it("speichert das Passwort gehasht", async () => {
    await signUp("marcel", "geheim123");
    const [account] = await db.select().from(accounts).all();
    expect(account.providerId).toBe("credential");
    expect(account.password).not.toContain("geheim123");
  });

  it("prüft Benutzername, Passwortlänge und Dubletten", async () => {
    expect((await signUp("a", "geheim123")).statusCode).toBe(400);
    expect((await signUp("mit leerzeichen", "geheim123")).statusCode).toBe(400);
    expect((await signUp("marcel", "kurz")).statusCode).toBe(400);
    expect((await post("/api/auth/sign-up/email", { password: "geheim123" })).statusCode).toBe(400);
    expect((await signUp("marcel", "geheim123")).statusCode).toBe(200);
    expect((await signUp("Marcel", "geheim123")).statusCode).toBe(400);
  });

  it("ändert das Passwort nur mit dem aktuellen", async () => {
    const cookie = cookieOf(await signUp("marcel", "geheim123"));
    const change = (currentPassword: string) =>
      post("/api/auth/change-password", { currentPassword, newPassword: "neuesPasswort1" }, cookie);
    expect((await change("falsch123")).statusCode).toBe(400);
    expect((await change("geheim123")).statusCode).toBe(200);
    expect((await post("/api/auth/sign-in/username", { username: "marcel", password: "neuesPasswort1" })).statusCode).toBe(200);
  });

  it("übernimmt beim ersten Konto den alten Standardnutzer samt Lernstand", async () => {
    const [legacy] = await db.insert(users).values({ username: "default", learningMode: "lemma" }).returning().all();
    const [lemma] = await db.insert(lemmas).values({ baseForm: "猫", pos: "NOUN" }).returning().all();
    await db.insert(learningProgress).values({ userId: legacy.id, lemmaId: lemma.id, status: "known" }).run();

    const response = await signUp("marcel", "geheim123");
    const userId = Number(response.json().user.id);
    expect((await db.select().from(users).all()).map((u) => u.username)).toEqual(["marcel"]);
    expect(await db.select().from(learningProgress).all()).toMatchObject([{ userId, status: "known" }]);
    expect((await get("/api/settings", cookieOf(response))).json()).toMatchObject({ learningMode: "lemma" });
  });

  it("macht nur das erste Konto zum Administrator", async () => {
    const config = async () => (await get("/api/auth/app-config")).json();
    const isAdmin = async (cookie: string) => (await get("/api/auth/get-session", cookie)).json().user.isAdmin;
    expect(await config()).toMatchObject({ setupRequired: true });

    const first = cookieOf(await signUp("marcel", "geheim123"));
    expect(await config()).toMatchObject({ setupRequired: false });
    const second = cookieOf(await signUp("anna", "geheim123"));
    expect(await isAdmin(first)).toBe(true);
    expect(await isAdmin(second)).toBe(false);
  });

  it("vergibt bei gleichzeitiger Einrichtung nur einen Administrator", async () => {
    await Promise.all(["marcel", "anna", "ben"].map((name) => signUp(name, "geheim123")));
    expect((await db.select().from(users).all()).filter((u) => u.isAdmin)).toHaveLength(1);
  });

  it("lässt niemanden sich selbst zum Administrator machen", async () => {
    await signUp("marcel", "geheim123");
    await post("/api/auth/sign-up/email", { username: "anna", password: "geheim123", isAdmin: true });
    const cookie = cookieOf(await signUp("ben", "geheim123"));
    await post("/api/auth/update-user", { isAdmin: true }, cookie);
    expect((await db.select().from(users).all()).filter((u) => u.isAdmin).map((u) => u.username)).toEqual(["marcel"]);
  });

  it("lässt sich die Registrierung abschalten, nur das Admin-Konto geht noch", async () => {
    await setup({ allowRegistration: false });
    expect((await signUp("marcel", "geheim123")).statusCode).toBe(200);
    expect((await signUp("anna", "geheim123")).statusCode).toBe(400);
    expect((await get("/api/auth/app-config")).json()).toMatchObject({ registration: false, setupRequired: false });
  });
});

describe("Jellyfin (optional)", () => {
  it("meldet die Konfiguration", async () => {
    expect((await get("/api/auth/app-config")).json()).toEqual({
      setupRequired: true,
      registration: true,
      jellyfin: { url: "https://jellyfin.test" },
    });
    await setup({ jellyfin: null });
    expect((await get("/api/auth/app-config")).json().jellyfin).toBeNull();
    expect((await jellyfinLogin()).statusCode).toBe(404);
  });

  it("legt beim ersten Jellyfin-Login ein Konto an und nutzt es danach wieder", async () => {
    const first = await jellyfinLogin();
    expect(first.statusCode).toBe(200);
    expect(first.json().user).toMatchObject({ name: "anna", username: "jf_anna" });
    const cookie = cookieOf(first);
    expect(await providers(cookie)).toEqual(["jellyfin"]);
    expect((await get("/api/media", cookie)).statusCode).toBe(200);

    const second = await jellyfinLogin();
    expect(second.json().user.id).toBe(first.json().user.id);
    expect(await db.select().from(users).all()).toHaveLength(1);

    expect((await jellyfinLogin("falsch")).statusCode).toBe(401);
  });

  it("verknüpft ein lokales Konto mit Jellyfin und löst es wieder", async () => {
    const cookie = cookieOf(await signUp("marcel", "geheim123"));

    const linked = await post("/api/auth/jellyfin/link", { username: "anna", password: "jellypass" }, cookie);
    expect(linked.statusCode).toBe(200);
    expect(await providers(cookie)).toEqual(["credential", "jellyfin"]);
    expect((await db.select().from(accounts).all()).find((a) => a.providerId === "jellyfin")?.accessToken).toBe("token-anna");

    // Jellyfin-Login landet jetzt im verknüpften Konto
    expect((await jellyfinLogin()).json().user.username).toBe("marcel");

    expect((await post("/api/auth/jellyfin/unlink", {}, cookie)).statusCode).toBe(200);
    expect(await providers(cookie)).toEqual(["credential"]);
  });

  it("verknüpft ein Jellyfin-Konto nicht mit zwei Nutzern", async () => {
    await jellyfinLogin();
    const cookie = cookieOf(await signUp("marcel", "geheim123"));
    expect((await post("/api/auth/jellyfin/link", { username: "anna", password: "jellypass" }, cookie)).statusCode).toBe(409);
  });

  it("verhindert, dass sich ein Nur-Jellyfin-Konto aussperrt, und erlaubt ein Passwort", async () => {
    const cookie = cookieOf(await jellyfinLogin());
    expect((await post("/api/auth/jellyfin/unlink", {}, cookie)).statusCode).toBe(400);

    expect((await post("/api/auth/set-password", { newPassword: "kurz" }, cookie)).statusCode).toBe(400);
    expect((await post("/api/auth/set-password", { newPassword: "eigenes123" }, cookie)).statusCode).toBe(200);
    expect((await post("/api/auth/set-password", { newPassword: "nochmal123" }, cookie)).statusCode).toBe(400);
    expect(await providers(cookie)).toEqual(["credential", "jellyfin"]);
    expect((await post("/api/auth/sign-in/username", { username: "jf_anna", password: "eigenes123" })).statusCode).toBe(200);
    expect((await post("/api/auth/jellyfin/unlink", {}, cookie)).statusCode).toBe(200);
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
