import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuth } from "../src/auth/auth.js";
import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { learningProgress, lemmas, serverSettings, users } from "../src/db/schema.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings, type ServerSettingsValues } from "../src/server/settings.js";
import { setAdmin } from "../src/users/admin.js";
import { cookieOf, ORIGIN } from "./helpers/auth.js";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let user: string;

/** Anfragen an Jellyfin samt Anmeldung */
const jellyfinCalls: string[] = [];

/** Attrappe: Jellyfin unter jellyfin.test, TMDB akzeptiert nur "good-key". */
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  if (["jellyfin.test", "anderes.test"].includes(url.host)) {
    if (url.pathname === "/System/Info/Public") return Response.json({ Id: "server" });
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    jellyfinCalls.push(`${url.host}${url.pathname} ${authorization}`);
    if (url.pathname === "/System/Info") return new Response("{}", { status: authorization.includes('Token="jf-key') ? 200 : 401 });
    return url.pathname === "/Items" ? Response.json({ Items: [] }) : new Response(null, { status: 204 });
  }
  if (url.host === "api.themoviedb.org") {
    return url.searchParams.get("api_key") === "good-key" ? Response.json({ results: [] }) : new Response("", { status: 401 });
  }
  if (url.host === "api-free.deepl.com") {
    return new Headers(init?.headers).get("authorization") === "DeepL-Auth-Key dl-key:fx"
      ? Response.json({ character_count: 1200, character_limit: 500_000 })
      : new Response("", { status: 403 });
  }
  if (url.host === "api.deepl.com") return new Response("", { status: 403 });
  if (url.host === "jimaku.cc") {
    return new Headers(init?.headers).get("authorization") === "jm-key" ? Response.json([]) : new Response("", { status: 401 });
  }
  if (url.host === "api.opensubtitles.com") {
    if (new Headers(init?.headers).get("api-key") !== "os-key") return new Response("", { status: 403 });
    if (url.pathname.endsWith("/login")) {
      const { password } = JSON.parse(String(init?.body)) as { password: string };
      return password === "os-pass" ? Response.json({ token: "jwt", base_url: url.host }) : new Response("", { status: 401 });
    }
    return Response.json({ data: [] });
  }
  throw new Error("unreachable");
}) as typeof fetch;

async function setup(env: Partial<ServerSettingsValues> = {}) {
  db = await createTestDb();
  const settings = await createServerSettings(db, { env, fetch: fakeFetch });
  const auth = createAuth({
    db,
    secret: "watchabulary-test-secret-0123456789abcdef",
    baseURL: ORIGIN,
    rateLimit: false,
    get jellyfin() {
      return settings.jellyfin;
    },
    get jellyfinConnected() {
      return settings.jellyfinSession !== null;
    },
    get allowRegistration() {
      return settings.values.allowRegistration;
    },
  });
  app = await buildApp({
    db,
    tokenizer,
    dictionary: null,
    auth,
    settings,
    get jellyfin() {
      return settings.jellyfin;
    },
    get jellyfinSession() {
      return settings.jellyfinSession;
    },
    get tmdb() {
      return settings.tmdb;
    },
  });
  admin = cookieOf(await signUp("marcel"));
  user = cookieOf(await signUp("anna"));
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (method: Method, url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const signUp = (username: string) => call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" });
const signIn = (username: string, password: string) => call("POST", "/api/auth/sign-in/username", "", { username, password });
const idOf = async (username: string) => (await db.select().from(users).all()).find((u) => u.username === username)!.id;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => await setup());

describe("Rechte", () => {
  const adminRoutes: [Method, string][] = [
    ["POST", "/api/import"],
    ["POST", "/api/jellyfin/import"],
    ["GET", `/api/jellyfin/items/${"b".repeat(32)}/subtitle-search`],
    ["PUT", "/api/media-units/1/jellyfin"],
    ["DELETE", "/api/media-units/1"],
    ["PUT", "/api/media-units/1/subtitles"],
    ["POST", "/api/media/1/artwork"],
    ["GET", "/api/admin/settings"],
    ["PUT", "/api/admin/settings"],
    ["GET", "/api/admin/version"],
    ["GET", "/api/admin/stats"],
    ["GET", "/api/admin/users"],
    ["POST", "/api/admin/users"],
    ["PATCH", "/api/admin/users/1"],
    ["POST", "/api/admin/users/1/password"],
    ["DELETE", "/api/admin/users/1"],
  ];

  it.each(adminRoutes)("%s %s nur für Admins", async (method, url) => {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    expect((await call(method, url, "", body)).statusCode).toBe(401);
    expect((await call(method, url, user, body)).statusCode).toBe(403);
    expect((await call(method, url, admin, body)).statusCode).not.toBe(403);
  });

  it("lässt sich nicht mit kodierten Pfaden umgehen", async () => {
    for (const url of ["/%61pi/media", "/api/%61dmin/users", "/%61pi/admin/users"]) {
      expect((await call("GET", url, "")).statusCode).toBe(401);
    }
    for (const url of ["/api/%61dmin/users", "/%61pi/admin/users"]) {
      expect((await call("GET", url, user)).statusCode).toBe(403);
    }
  });

  it("entzieht Rechte sofort, auch bei offener Sitzung", async () => {
    const annaId = await idOf("anna");
    expect((await call("PATCH", `/api/admin/users/${annaId}`, admin, { isAdmin: true })).statusCode).toBe(204);
    expect((await call("GET", "/api/admin/users", user)).statusCode).toBe(200);
    await call("PATCH", `/api/admin/users/${annaId}`, admin, { isAdmin: false });
    expect((await call("GET", "/api/admin/users", user)).statusCode).toBe(403);
  });
});

describe("Version", () => {
  it("nennt die Version aus der package.json und den Commit des Images", async () => {
    const get = async () => (await call("GET", "/api/admin/version", admin)).json();
    expect(await get()).toEqual({ version: expect.stringMatching(/^\d+\.\d+\.\d+$/), commit: null });
    vi.stubEnv("APP_COMMIT", "abc1234");
    expect(await get()).toMatchObject({ commit: "abc1234" });
    vi.unstubAllEnvs();
  });
});

describe("Benutzerverwaltung", () => {
  it("listet Konten ohne Geheimnisse", async () => {
    const response = await call("GET", "/api/admin/users", admin);
    expect(response.json()).toMatchObject([
      { username: "marcel", isAdmin: true, hasPassword: true, jellyfinLinked: false, words: 0 },
      { username: "anna", isAdmin: false },
    ]);
    expect(new Date(response.json()[0].lastActiveAt).getFullYear()).toBe(new Date().getFullYear());
    expect(response.body).not.toMatch(/token|"password":/i);
  });

  it("zählt Wörter und letzte Aktivität je Konto", async () => {
    await call("POST", "/api/admin/users", admin, { username: "ben", password: "geheim123" });
    const added = await db.insert(lemmas).values(["猫", "犬"].map((baseForm) => ({ baseForm, pos: "NOUN" }))).returning().all();
    const anna = await idOf("anna");
    await db.insert(learningProgress).values(added.map((lemma) => ({ userId: anna, lemmaId: lemma.id, status: "known" as const }))).run();
    const list = (await call("GET", "/api/admin/users", admin)).json() as { words: number; lastActiveAt: string | null }[];
    expect(list.map((u) => u.words)).toEqual([0, 2, 0]);
    expect(list.map((u) => u.lastActiveAt !== null)).toEqual([true, true, false]);
  });

  it("legt Konten an, auch bei abgeschalteter Registrierung", async () => {
    await call("PUT", "/api/admin/settings", admin, { allowRegistration: false });
    expect((await signUp("ben")).statusCode).toBe(400);
    const create = (username: string, password = "geheim123") => call("POST", "/api/admin/users", admin, { username, password });
    expect((await create("Ben")).statusCode).toBe(201);
    expect((await signIn("ben", "geheim123")).statusCode).toBe(200);
    expect((await create("ben")).statusCode).toBe(409);
    expect((await create("mit leerzeichen")).statusCode).toBe(400);
    expect((await create("clara", "kurz")).statusCode).toBe(400);
  });

  it("setzt ein Passwort zurück und beendet die Sitzungen", async () => {
    const url = `/api/admin/users/${(await idOf("anna"))}/password`;
    expect((await call("POST", url, admin, { newPassword: "kurz" })).statusCode).toBe(400);
    expect((await call("GET", "/api/media", user)).statusCode).toBe(200);
    expect((await call("POST", url, admin, { newPassword: "neuesPasswort1" })).statusCode).toBe(204);
    expect((await call("GET", "/api/media", user)).statusCode).toBe(401);
    expect((await signIn("anna", "geheim123")).statusCode).toBe(401);
    expect((await signIn("anna", "neuesPasswort1")).statusCode).toBe(200);
  });

  it("löscht ein Konto samt Lernstand", async () => {
    const [lemma] = await db.insert(lemmas).values({ baseForm: "猫", pos: "NOUN" }).returning().all();
    await db.insert(learningProgress).values([
      { userId: await idOf("anna"), lemmaId: lemma.id, status: "known" },
      { userId: await idOf("marcel"), lemmaId: lemma.id, status: "known" },
    ]).run();
    expect((await call("DELETE", `/api/admin/users/${(await idOf("anna"))}`, admin)).statusCode).toBe(204);
    expect((await db.select().from(users).all()).map((u) => u.username)).toEqual(["marcel"]);
    expect(await db.select().from(learningProgress).all()).toMatchObject([{ userId: await idOf("marcel") }]);
    expect((await call("GET", "/api/media", user)).statusCode).toBe(401);
    expect((await call("DELETE", "/api/admin/users/999", admin)).statusCode).toBe(404);
  });

  it("behält immer einen Admin", async () => {
    const own = `/api/admin/users/${(await idOf("marcel"))}`;
    expect((await call("PATCH", own, admin, { isAdmin: false })).statusCode).toBe(400);
    expect((await call("DELETE", own, admin)).statusCode).toBe(400);

    // Zwei Admins entziehen sich gegenseitig die Rechte: nur der erste kommt durch
    await setAdmin(db, await idOf("marcel"), await idOf("anna"), true);
    await setAdmin(db, await idOf("marcel"), await idOf("anna"), false);
    await expect(setAdmin(db, await idOf("anna"), await idOf("marcel"), false)).rejects.toThrow(/Admins only/);
  });
});

describe("Server-Einstellungen", () => {
  const put = (payload: object) => call("PUT", "/api/admin/settings", admin, payload);

  it("wirkt ohne Neustart und gibt den TMDB-Schlüssel nicht heraus", async () => {
    const response = await put({ allowRegistration: false, jellyfinUrl: "https://jellyfin.test/", tmdbApiKey: "good-key" });
    expect(response.json()).toEqual({
      allowRegistration: false,
      activeLanguages: ["ja", "en"],
      autoImport: "tracks",
      autoImportSeries: null,
      jellyfinUrl: "https://jellyfin.test",
      jellyfinApiKeySet: false,
      jellyfinAccount: null,
      tmdbLanguage: "en-US",
      tmdbConfigured: true,
      jimakuConfigured: false,
      openSubtitlesConfigured: false,
      openSubtitlesUsername: null,
      openSubtitlesPasswordSet: false,
      deeplConfigured: false,
      bookorbitUrl: null,
      bookorbitConfigured: false,
      oidcConfigured: false,
      oidcIssuer: null,
      oidcClientId: null,
      oidcClientSecretSet: false,
      oidcName: "Single sign-on",
      oidcAllowSignUp: true,
      publicUrl: null,
      videoQuality: "1080p",
      sceneLeadIn: 2,
      sceneLeadOut: 2,
      watchForEveryone: false,
      locked: [],
    });
    expect((await call("GET", "/api/admin/settings", admin)).body).not.toContain("good-key");
    expect((await call("GET", "/api/auth/app-config", "")).json()).toMatchObject({
      registration: false,
      jellyfin: { url: "https://jellyfin.test" },
    });
    expect((await call("GET", "/api/features", user)).json()).toEqual({ tmdb: true, jellyfin: true, dictionary: "missing", translation: false, bookorbit: false });
    // Bleibt gespeichert
    expect((await createServerSettings(db)).values).toMatchObject({ allowRegistration: false, tmdbApiKey: "good-key" });

    await put({ jellyfinUrl: "", tmdbApiKey: null });
    expect((await call("GET", "/api/features", user)).json()).toEqual({ tmdb: false, jellyfin: false, dictionary: "missing", translation: false, bookorbit: false });
  });

  const connected = async () => (await call("GET", "/api/auth/app-config", "")).json().jellyfin?.connected;

  it("verbindet Jellyfin mit einem API-Schlüssel, nur für den eingestellten Server", async () => {
    jellyfinCalls.length = 0;
    expect((await put({ jellyfinApiKey: "jf-key" })).statusCode).toBe(400); // noch kein Server
    expect((await put({ jellyfinUrl: "https://jellyfin.test", jellyfinApiKey: "falsch" })).json().error).toBe("Jellyfin rejected the API key");
    expect((await put({ jellyfinUrl: "https://jellyfin.test", jellyfinApiKey: 'x", Token="y' })).statusCode).toBe(400);
    await put({ jellyfinUrl: "https://jellyfin.test" });
    expect(await connected()).toBe(false);

    const response = await put({ jellyfinApiKey: "jf-key" });
    expect(response.json()).toMatchObject({ jellyfinApiKeySet: true, jellyfinAccount: null });
    expect(response.body).not.toContain("jf-key");
    expect(await connected()).toBe(true);
    expect((await call("GET", "/api/jellyfin/library", admin)).statusCode).toBe(200);
    expect(jellyfinCalls.at(-1)).toMatch(/^jellyfin\.test\/Items .*Token="jf-key"/);
    // Übersteht einen Neustart
    expect((await createServerSettings(db)).jellyfinSession).toEqual({ userId: null, accessToken: "jf-key" });

    // Der Schlüssel geht nicht an einen anderen Server und wird in Jellyfin nie abgemeldet
    await put({ jellyfinUrl: "https://anderes.test" });
    expect(await connected()).toBe(false);
    await put({ jellyfinUrl: "https://jellyfin.test", jellyfinApiKey: "jf-key2" });
    expect(await connected()).toBe(true);
    expect((await put({ jellyfinApiKey: null })).json()).toMatchObject({ jellyfinApiKeySet: false, jellyfinUrl: "https://jellyfin.test" });
    expect(await connected()).toBe(false);
    expect(jellyfinCalls.filter((entry) => entry.includes("Logout") || entry.startsWith("anderes.test"))).toEqual([]);
  });

  it("behält eine frühere Jellyfin-Anmeldung, bis ein Schlüssel sie ablöst", async () => {
    const login = { url: "https://jellyfin.test", userId: "id-serien", userName: "serien", accessToken: "token-serien" };
    await db.insert(serverSettings).values([{ key: "jellyfinUrl", value: login.url }, { key: "jellyfinLogin", value: login }]).run();
    const before = await createServerSettings(db, { fetch: fakeFetch });
    expect(before.jellyfinSession).toMatchObject({ userId: "id-serien", accessToken: "token-serien" });
    expect(before.describe()).toMatchObject({ jellyfinApiKeySet: false, jellyfinAccount: "serien" });
    expect((await createServerSettings(db, { env: { jellyfinUrl: "https://anderes.test" } })).jellyfinSession).toBeNull();

    await before.update({ jellyfinApiKey: "jf-key" });
    expect(before.jellyfinSession).toEqual({ userId: null, accessToken: "jf-key" });
    expect(before.describe()).toMatchObject({ jellyfinApiKeySet: true, jellyfinAccount: null });
    expect(jellyfinCalls.at(-1)).toMatch(/^jellyfin\.test\/Sessions\/Logout .*token-serien/);
    await before.update({ jellyfinApiKey: null });
    expect(before.jellyfinSession).toBeNull();
  });

  it("lehnt falsche Werte ab und speichert dann nichts", async () => {
    const bad = [
      { jellyfinUrl: "ftp://jellyfin.test" },
      { jellyfinUrl: "https://nirgends.test" },
      { tmdbApiKey: "falsch" },
      { tmdbLanguage: "deutsch" },
      { allowRegistration: "nein" },
      { unbekannt: 1 },
      { allowRegistration: false, tmdbApiKey: "falsch" },
    ];
    for (const payload of bad) expect((await put(payload)).statusCode).toBe(400);
    expect(await db.select().from(serverSettings).all()).toEqual([]);
  });

  it("prüft den Schlüssel für Jimaku und gibt ihn nicht heraus", async () => {
    expect((await put({ jimakuApiKey: "falsch" })).json().error).toBe("Jimaku rejected the API key");
    const saved = await put({ jimakuApiKey: "jm-key" });
    expect(saved.json()).toMatchObject({ jimakuConfigured: true });
    expect(saved.body).not.toContain("jm-key");
    expect((await put({ jimakuApiKey: null })).json()).toMatchObject({ jimakuConfigured: false });
  });

  it("prüft den Schlüssel für DeepL und zeigt den Verbrauch", async () => {
    expect((await call("GET", "/api/admin/deepl/usage", admin)).statusCode).toBe(404);
    expect((await put({ deeplApiKey: "falsch:fx" })).json().error).toBe("DeepL rejected the API key");
    const saved = await put({ deeplApiKey: "dl-key:fx" });
    expect(saved.json()).toMatchObject({ deeplConfigured: true });
    expect(saved.body).not.toContain("dl-key");
    expect((await call("GET", "/api/admin/deepl/usage", admin)).json()).toEqual({
      plan: "free",
      used: 1200,
      limit: 500_000,
      key: null,
      left: 498_800,
      periodEnd: null,
    });
    expect((await call("GET", "/api/admin/deepl/usage", user)).statusCode).toBe(403);
    expect((await put({ deeplApiKey: null })).json()).toMatchObject({ deeplConfigured: false });
  });

  it("prüft die Zugangsdaten für OpenSubtitles und gibt sie nicht heraus", async () => {
    const account = { openSubtitlesUsername: "marcel", openSubtitlesPassword: "os-pass" };
    expect((await put({ openSubtitlesApiKey: "falsch" })).json().error).toMatch(/API key/);
    expect((await put(account)).json().error).toMatch(/needs an API key/);
    expect((await put({ openSubtitlesApiKey: "os-key", openSubtitlesUsername: "marcel" })).json().error).toMatch(/both/);
    expect((await put({ openSubtitlesApiKey: "os-key", ...account, openSubtitlesPassword: "falsch" })).json().error).toMatch(/username or password/);
    expect(await db.select().from(serverSettings).all()).toEqual([]);

    const saved = await put({ openSubtitlesApiKey: "os-key", ...account });
    expect(saved.json()).toMatchObject({ openSubtitlesConfigured: true, openSubtitlesUsername: "marcel", openSubtitlesPasswordSet: true });
    expect(saved.body).not.toMatch(/os-key|os-pass/);

    const removed = await put({ openSubtitlesApiKey: null, openSubtitlesUsername: null, openSubtitlesPassword: null });
    expect(removed.json()).toMatchObject({ openSubtitlesConfigured: false, openSubtitlesPasswordSet: false });
  });

  it("speichert Qualität, Vor- und Nachlauf der Szenen", async () => {
    const scenes = { videoQuality: "720p", sceneLeadIn: 0, sceneLeadOut: 3.5 };
    expect((await put(scenes)).json()).toMatchObject(scenes);
    for (const wrong of [{ videoQuality: "4k" }, { sceneLeadIn: -1 }, { sceneLeadOut: 11 }, { sceneLeadIn: "2" }]) {
      expect((await put(wrong)).statusCode).toBe(400);
    }
    expect((await call("GET", "/api/admin/settings", admin)).json()).toMatchObject(scenes);
  });

  it("gibt Umgebungsvariablen den Vorrang", async () => {
    await setup({ tmdbLanguage: "ja-JP" });
    expect((await call("GET", "/api/admin/settings", admin)).json()).toMatchObject({ tmdbLanguage: "ja-JP", locked: ["tmdbLanguage"] });
    expect((await put({ tmdbLanguage: "de-DE" })).json().error).toMatch(/environment variable/);
  });
});
