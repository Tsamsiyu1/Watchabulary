import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createAuth } from "../src/auth/auth.js";
import type { Db } from "../src/db/index.js";
import { accounts, users } from "../src/db/schema.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import { cookieOf } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";
import { startFakeOidc } from "./helpers/fake-oidc.js";

const PUBLIC = "https://wb.example.org";

let tokenizer: Tokenizer;
let provider: Awaited<ReturnType<typeof startFakeOidc>>;
let db: Db;
let app: FastifyInstance;
let admin: string;

const call = (method: "GET" | "POST" | "PUT", url: string, cookie = "", payload?: object) =>
  // Wie hinter einem HTTPS-Proxy: Der Server selbst sieht nur http
  app.inject({ method, url, headers: { host: "wb.example.org", origin: PUBLIC, cookie }, ...(payload ? { payload } : {}) });
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" }));
const put = (payload: object) => call("PUT", "/api/admin/settings", admin, payload);
const connection = () => ({ oidcIssuer: provider.issuer, oidcClientId: "wb", oidcClientSecret: "oidc-secret", oidcName: "Authentik", publicUrl: `${PUBLIC}/` });
const me = async (cookie: string) => (await call("GET", "/api/auth/get-session", cookie)).json()?.user;

/** Der ganze Weg: starten, beim Anbieter anmelden, zurückkommen. */
async function flow(action: "sign-in/social" | "link-social" = "sign-in/social", cookie = "") {
  const started = await call("POST", `/api/auth/${action}`, cookie, {
    provider: "oidc",
    callbackURL: "/review?episode=3",
    errorCallbackURL: "/login?redirect=%2F",
    disableRedirect: true,
  });
  expect(started.statusCode, started.body).toBe(200);
  const back = new URL((await fetch(started.json().url, { redirect: "manual" })).headers.get("location")!);
  expect(back.origin + back.pathname).toBe(`${PUBLIC}/api/auth/callback/oidc`);
  const done = await call("GET", back.pathname + back.search, [cookie, cookieOf(started)].filter(Boolean).join("; "));
  expect(done.statusCode, done.body).toBe(302);
  return { location: String(done.headers.location), cookie: cookieOf(done) };
}

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
  provider = await startFakeOidc();
});
afterAll(async () => {
  tokenizer.close();
  await provider.close();
});
beforeEach(async () => await setup());

async function setup(passwordLogin?: boolean) {
  provider.state.claims = { sub: "u1", preferred_username: "Anna", name: "Anna A.", email: "anna@example.org", email_verified: true };
  provider.state.algorithms = ["RS256"];
  provider.state.nonce = undefined;
  db = await createTestDb();
  const settings = await createServerSettings(db);
  const auth = createAuth({
    db,
    secret: "watchabulary-test-secret-0123456789abcdef",
    rateLimit: false,
    passwordLogin,
    get allowRegistration() {
      return settings.values.allowRegistration;
    },
    get oidc() {
      return settings.oidc;
    },
  });
  app = await buildApp({ db, tokenizer, dictionary: null, auth, settings });
  admin = await signUp("marcel");
}

describe("OIDC-Einstellungen", () => {
  it("wirkt ohne Neustart und gibt das Secret nicht heraus", async () => {
    expect((await call("GET", "/api/auth/app-config")).json().oidc).toBeNull();
    // Authentik zeigt auch die ganze Discovery-Adresse an
    const saved = await put({ ...connection(), oidcIssuer: `${provider.issuer}.well-known/openid-configuration` });
    expect(saved.json()).toMatchObject({ oidcConfigured: true, oidcClientSecretSet: true, oidcIssuer: provider.issuer.slice(0, -1), publicUrl: PUBLIC });
    expect(saved.body).not.toContain("oidc-secret");
    expect((await call("GET", "/api/auth/app-config")).json().oidc).toEqual({ name: "Authentik", url: PUBLIC });
    // Bestehende Sitzungen gelten weiter
    expect((await me(admin)).username).toBe("marcel");

    await put({ oidcIssuer: null, oidcClientId: null, oidcClientSecret: null, oidcName: null });
    expect((await call("GET", "/api/auth/app-config")).json().oidc).toBeNull();
    expect((await call("POST", "/api/auth/sign-in/social", "", { provider: "oidc" })).statusCode).toBe(404);
  });

  it("lehnt unvollständige und unbrauchbare Anbieter ab", async () => {
    expect((await put({ oidcIssuer: provider.issuer })).json().error).toMatch(/client ID/);
    expect((await put({ ...connection(), oidcIssuer: provider.origin })).json().error).toMatch(/No OpenID Connect provider/);
    provider.state.algorithms = ["HS256"];
    expect((await put(connection())).json().error).toMatch(/signing key/);
    expect((await call("GET", "/api/admin/settings", admin)).json()).toMatchObject({ oidcConfigured: false, oidcIssuer: null });
  });
});

describe("OIDC-Anmeldung", () => {
  beforeEach(async () => {
    expect((await put(connection())).statusCode).toBe(200);
  });

  it("merkt sich, wann und womit sich jemand zuletzt angemeldet hat", async () => {
    await put({ allowRegistration: true });
    await call("PUT", "/api/admin/default-access", admin, { libraries: ["anime"], maxAge: 12, allowUnrated: false, titles: [], watchVideos: false, exportMedia: true });
    await flow();
    const list = (await call("GET", "/api/admin/users", admin)).json() as { username: string; lastLoginAt: string }[];
    expect(list).toMatchObject([
      { username: "marcel", lastLoginMethod: "password", access: { libraries: null } },
      { username: "anna", lastLoginMethod: "oidc", access: { libraries: ["anime"], maxAge: 12 } },
    ]);
    expect(Date.now() - Date.parse(list[1].lastLoginAt)).toBeLessThan(60_000);
  });

  it("legt beim ersten Mal ein Konto an, auch bei geschlossener Registrierung, und nutzt es danach wieder", async () => {
    await put({ allowRegistration: false });
    const first = await flow();
    expect(first.location).toBe("/review?episode=3");
    const user = await me(first.cookie);
    expect(user).toMatchObject({ username: "anna", name: "Anna A.", isAdmin: false });
    expect((await call("GET", "/api/media", first.cookie)).statusCode).toBe(200);

    // Umbenannt beim Anbieter: weiter dasselbe Konto
    provider.state.claims = { ...provider.state.claims, preferred_username: "anna2", email: "neu@example.org" };
    expect((await me((await flow()).cookie)).id).toBe(user.id);
    expect(await db.select().from(users).all()).toHaveLength(2);
  });

  it("ordnet ein bestehendes Konto über den Benutzernamen zu, auch wenn keine neuen entstehen dürfen", async () => {
    await put({ oidcAllowSignUp: false });
    provider.state.claims = { sub: "u2", preferred_username: "Marcel", email: "egal@example.org" };
    const before = await me(admin);
    expect(await me((await flow()).cookie)).toMatchObject({ id: before.id, username: "marcel", name: before.name, isAdmin: true });
    // Danach zählt die Verknüpfung, nicht mehr der Name
    provider.state.claims = { sub: "u2", preferred_username: "umbenannt" };
    expect((await me((await flow()).cookie)).id).toBe(before.id);
  });

  it("gibt ein schon verknüpftes Konto keinem zweiten mit gleichem Namen", async () => {
    provider.state.claims = { sub: "u2", preferred_username: "marcel" };
    await flow();
    provider.state.claims = { sub: "u9", preferred_username: "marcel" };
    expect(await me((await flow()).cookie)).toMatchObject({ username: "marcel_1", isAdmin: false });
  });

  it("ordnet weder über E-Mail noch über andere Namen zu", async () => {
    for (const [sub, claims] of Object.entries({
      a: { preferred_username: "fremd", email: "marcel@users.invalid", email_verified: true, isAdmin: true },
      b: { name: "marcel", nickname: "marcel", email: "marcel@example.org" },
      c: { preferred_username: "marcel@example.org" },
    })) {
      provider.state.claims = { sub, ...claims };
      const user = await me((await flow()).cookie);
      expect(user.username, sub).not.toBe("marcel");
      expect(user.isAdmin, sub).toBe(false);
    }
  });

  it("nimmt bei der Registrierung keine E-Mail aus der Anfrage", async () => {
    await call("POST", "/api/auth/sign-up/email", "", { username: "ben", password: "geheim123", email: "oidc-x@users.invalid" });
    expect((await db.select().from(users).all()).map((u) => u.email)).toEqual(["marcel@users.invalid", "ben@users.invalid"]);
  });

  it("kommt ohne E-Mail und mit unbrauchbarem Namen zurecht", async () => {
    provider.state.claims = { sub: "u3", preferred_username: "日本" };
    expect((await me((await flow()).cookie)).username).toBe("user");
  });

  it("legt ohne Erlaubnis kein Konto an", async () => {
    await put({ oidcAllowSignUp: false });
    const { location } = await flow();
    expect(location).toBe("/login?redirect=%2F&error=signup_disabled");
    expect(await db.select().from(users).all()).toHaveLength(1);
  });

  it("verknüpft das eigene Konto und löst es nur mit anderem Anmeldeweg", async () => {
    expect((await flow("link-social", admin)).location).toBe("/review?episode=3");
    expect((await me((await flow()).cookie)).username).toBe("marcel");

    const other = await signUp("ben");
    expect((await flow("link-social", other)).location).toContain("error=account_already_linked_to_different_user");

    expect((await call("POST", "/api/auth/oidc/unlink", admin, {})).statusCode).toBe(200);
    const fresh = await flow();
    expect((await me(fresh.cookie)).username).toBe("anna");
    expect((await call("POST", "/api/auth/oidc/unlink", fresh.cookie, {})).statusCode).toBe(400);
  });

  it("trennt gleiche Nutzer-IDs verschiedener Anbieter", async () => {
    await flow();
    const second = await startFakeOidc();
    try {
      await put({ oidcIssuer: second.issuer });
      second.state.claims = { ...second.state.claims, preferred_username: "berta" };
      expect((await me((await flow()).cookie)).username).toBe("berta");
      expect((await db.select().from(accounts).all()).filter((a) => a.providerId === "oidc")).toHaveLength(2);
    } finally {
      await second.close();
    }
  });

  it("lehnt ein fremdes ID-Token und eine Rückkehr ohne Anmelde-Cookie ab", async () => {
    provider.state.nonce = "anderswo";
    expect((await flow()).location).toContain("error=unable_to_get_user_info");
    provider.state.nonce = undefined;

    const started = await call("POST", "/api/auth/sign-in/social", "", { provider: "oidc", callbackURL: "/", errorCallbackURL: "/login", disableRedirect: true });
    const back = new URL((await fetch(started.json().url, { redirect: "manual" })).headers.get("location")!);
    const done = await call("GET", back.pathname + back.search);
    expect(done.headers.location).toMatch(/^\/login\?error=state_mismatch/);
    expect(cookieOf(done)).not.toContain("session_token=");
  });

  it("leitet nach der Anmeldung nicht auf fremde Seiten", async () => {
    const response = await call("POST", "/api/auth/sign-in/social", "", { provider: "oidc", callbackURL: "https://evil.example" });
    expect(response.statusCode).toBe(403);
  });
});

describe("Ohne Passwort-Anmeldung", () => {
  const passwordSignIn = () => call("POST", "/api/auth/sign-in/username", "", { username: "marcel", password: "geheim123" });
  beforeEach(async () => await setup(false));

  it("sperrt Passwort, Jellyfin und Registrierung erst mit eingerichtetem Anbieter", async () => {
    expect((await call("GET", "/api/auth/app-config")).json()).toMatchObject({ passwordLogin: true, registration: true });
    expect((await passwordSignIn()).statusCode).toBe(200);

    await put(connection());
    expect((await call("GET", "/api/auth/app-config")).json()).toMatchObject({ passwordLogin: false, registration: false });
    expect((await passwordSignIn()).statusCode).toBe(403);
    expect((await call("POST", "/api/auth/sign-in/email", "", { email: "marcel@users.invalid", password: "geheim123" })).statusCode).toBe(403);
    expect((await call("POST", "/api/auth/sign-in/jellyfin", "", { username: "a", password: "b" })).statusCode).toBe(403);
    expect((await call("POST", "/api/auth/sign-up/email", "", { username: "ben", password: "geheim123" })).statusCode).toBe(400);

    provider.state.claims = { sub: "u2", preferred_username: "marcel" };
    const { cookie } = await flow();
    expect((await me(cookie)).username).toBe("marcel");
    expect((await call("POST", "/api/auth/oidc/unlink", cookie, {})).statusCode).toBe(403);
  });
});
