import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth, username } from "better-auth/plugins";
import { and, eq, ne } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { accounts, learningProgress, sessions, users, verifications, type LoginMethod } from "../db/schema.js";
import { applyDefaultAccess } from "../users/access.js";
import type { JellyfinClient } from "../jellyfin/client.js";
import { AUTH_BASE_PATH } from "./constants.js";
import { placeholderEmail, uniqueUsername, watchabulary } from "./jellyfin-plugin.js";
import { OIDC_PROVIDER, oidcAccountPrefix, oidcProvider, oidcUnlink, type OidcSettings } from "./oidc.js";

/** Bis Version 0.1 gab es nur diesen Nutzer ohne Passwort. */
export const LEGACY_DEFAULT_USERNAME = "default";
export const MIN_PASSWORD_LENGTH = 8;
/** Setzt der Server selbst (server/app.ts), damit die Begrenzung der Anmeldeversuche je Adresse zählt */
export const CLIENT_IP_HEADER = "x-watchabulary-client-ip";

/** Bei abgeschalteter Passwort-Anmeldung gesperrt. Ohne sie wäre auch das Lösen von OIDC eine Sackgasse. */
const PASSWORD_PATHS = new Set(["/sign-in/username", "/sign-in/email", "/sign-in/jellyfin", "/set-password", "/change-password", "/oidc/unlink"]);

export interface AuthOptions {
  db: Db;
  /** Geheimnis zum Signieren der Cookies */
  secret: string;
  /** Öffentliche Adresse der App, z. B. https://watchabulary.example.org (leer: aus der Anfrage) */
  baseURL?: string;
  /** Weitere erlaubte Herkunftsadressen, z. B. der Vite-Entwicklungsserver */
  trustedOrigins?: string[];
  jellyfin?: JellyfinClient | null;
  /** Hat ein Admin das gemeinsame Jellyfin-Konto angemeldet? */
  jellyfinConnected?: boolean;
  allowRegistration?: boolean;
  /** Optionaler OpenID-Connect-Anbieter, z. B. Authentik */
  oidc?: OidcSettings | null;
  /** false: nur noch Anmeldung über OIDC. Gilt nur, solange ein Anbieter eingerichtet ist, sonst käme niemand mehr hinein */
  passwordLogin?: boolean;
  secureCookies?: boolean;
  /** Ersteinrichtung: Das erste Admin-Konto wurde angelegt */
  onSetup?: () => void;
  /** Begrenzung fehlgeschlagener Anmeldeversuche (in Tests aus) */
  rateLimit?: boolean;
}

/**
 * Better Auth liest den OIDC-Anbieter nur beim Erstellen. Ändert der Admin ihn, entsteht hier eine neue Instanz.
 * Sitzungen und laufende Anmeldungen liegen in der Datenbank und bleiben gültig.
 */
export function createAuth(options: AuthOptions) {
  let key: string | undefined;
  let instance: ReturnType<typeof buildAuth>;
  const current = () => {
    const oidc = options.oidc ?? null;
    const nextKey = JSON.stringify(oidc);
    if (nextKey !== key) {
      instance = buildAuth(options, oidc);
      key = nextKey;
    }
    return instance;
  };
  current();
  return {
    handler: (request: Request) => current().handler(request),
    get api() {
      return current().api;
    },
    get $context() {
      return current().$context;
    },
  };
}

function buildAuth(options: AuthOptions, oidc: OidcSettings | null) {
  const { db } = options;
  const usernameTaken = async (name: string) =>
    (await db.select({ id: users.id }).from(users).where(eq(users.username, name)).get()) !== undefined;
  const unlinkedEmail = async (name: string) => {
    const user = name && (await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.username, name)).get());
    if (!user || !oidc) return null;
    const own = await db
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(and(eq(accounts.userId, user.id), eq(accounts.providerId, OIDC_PROVIDER)))
      .all();
    return own.some(({ accountId }) => accountId.startsWith(oidcAccountPrefix(oidc))) ? null : user.email;
  };
  const passwordLogin = oidc === null || options.passwordLogin !== false;
  // Erst bei Bedarf lesen: Der Admin kann beides im laufenden Betrieb ändern
  const jellyfin = () => options.jellyfin ?? null;
  const allowRegistration = () => options.allowRegistration ?? true;

  return betterAuth({
    appName: "Watchabulary",
    basePath: AUTH_BASE_PATH,
    baseURL: options.baseURL || undefined,
    secret: options.secret,
    trustedOrigins: (request) => [...(options.trustedOrigins ?? []), ...ownOrigin(request)],
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: { user: users, session: sessions, account: accounts, verification: verifications },
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      autoSignIn: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    account: {
      // Jellyfin-Verknüpfung und Passwort dürfen beim selben Nutzer liegen
      accountLinking: {
        enabled: true,
        // Die E-Mail setzt oidcProvider selbst, sie steht dort für das Konto mit gleichem Benutzernamen
        requireLocalEmailVerified: false,
        trustedProviders: [OIDC_PROVIDER],
        allowDifferentEmails: true,
      },
    },
    // Fehler beim OIDC-Login ohne bekannte Herkunft, z. B. nach Ablauf der Anmeldung
    onAPIError: { errorURL: "/login" },
    user: {
      additionalFields: {
        learningMode: { type: "string", required: false, input: false, defaultValue: "form" },
        isAdmin: { type: "boolean", required: false, input: false, defaultValue: false },
      },
    },
    advanced: {
      database: { generateId: "serial" },
      useSecureCookies: options.secureCookies ?? false,
      cookiePrefix: "wb",
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // Ausdrücklich an, sonst schaltet Better Auth die Prüfung in Tests ab
      disableOriginCheck: false,
    },
    rateLimit: { enabled: options.rateLimit ?? true, window: 60, max: 100 },
    telemetry: { enabled: false },
    plugins: [
      username({ minUsernameLength: 3, maxUsernameLength: 32 }),
      watchabulary({
        jellyfin,
        jellyfinConnected: () => options.jellyfinConnected ?? false,
        allowRegistration: () => passwordLogin && allowRegistration(),
        passwordLogin,
        oidc: oidc && { name: oidc.name, url: oidc.publicUrl },
        setupRequired: async () => !(await hasAdmin(db)),
      }),
      oidcUnlink(),
      genericOAuth({ config: oidc ? [oidcProvider(oidc, { freeUsername: (wanted) => uniqueUsername(usernameTaken, wanted), unlinkedEmail })] : [] }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!passwordLogin && PASSWORD_PATHS.has(ctx.path)) {
          throw new APIError("FORBIDDEN", { code: "PASSWORD_LOGIN_DISABLED", message: "Password sign-in is turned off" });
        }
        if (ctx.path !== "/sign-up/email") return;
        // Das Admin-Konto lässt sich auch bei abgeschalteter Registrierung anlegen
        if (!(passwordLogin && allowRegistration()) && (await hasAdmin(db))) {
          throw new APIError("BAD_REQUEST", {
            code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
            message: "Registration is disabled",
          });
        }
        // Watchabulary registriert nur mit Benutzernamen: E-Mail und Name ergänzen
        const body = ctx.body as Record<string, unknown> | undefined;
        const name = typeof body?.username === "string" ? body.username.trim() : "";
        if (!body || !name) throw new APIError("BAD_REQUEST", { message: "Username is missing" });
        body.username = name;
        // Nie aus der Anfrage übernehmen: Über die E-Mail findet die OIDC-Anmeldung ihr Konto
        body.email = placeholderEmail(name);
        body.name ||= name;
      }),
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await applyDefaultAccess(db, Number(user.id));
            await takeOverLegacyUser(db, Number(user.id));
            if (await promoteFirstUser(db, Number(user.id))) options.onSetup?.();
          },
        },
      },
      session: {
        create: {
          after: async (session, ctx) => {
            const method = loginMethodOf(ctx?.path);
            if (!method) return;
            await db.update(users).set({ lastLoginAt: new Date(), lastLoginMethod: method }).where(eq(users.id, Number(session.userId))).run();
          },
        },
      },
    },
  });
}

/** Womit sich jemand anmeldet. null: neue Sitzung ohne Anmeldung, z. B. nach einem Passwortwechsel */
function loginMethodOf(path = ""): LoginMethod | null {
  if (path === "/sign-in/jellyfin") return "jellyfin";
  if (path.startsWith("/sign-in/") || path.startsWith("/sign-up/")) return "password";
  return path.includes("/callback/") ? "oidc" : null;
}

/**
 * Herkunft der Anfrage, wenn sie von der App selbst kommt. Hinter einem HTTPS-Proxy sieht der Server nur http,
 * deshalb zählt der Host ohne Protokoll. Leitet der Proxy auch den Host nicht weiter, hilft Sec-Fetch-Site:
 * Den Header setzt der Browser, eine fremde Seite kann ihn nicht fälschen.
 */
export function ownOrigin(request?: Request): string[] {
  const header = request?.headers.get("origin");
  // Platzhalter hätten in der Liste der erlaubten Adressen eine eigene Bedeutung
  if (!request || !header || !URL.canParse(header) || /[*?]/.test(header)) return [];
  const { origin, host } = new URL(header);
  const own = host === new URL(request.url).host || request.headers.get("sec-fetch-site") === "same-origin";
  return own ? [origin] : [];
}

export type Auth = ReturnType<typeof createAuth>;

/** Ohne Administrator ist die App noch nicht eingerichtet. */
export async function hasAdmin(db: Db): Promise<boolean> {
  return (await db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)).get()) !== undefined;
}

/** Macht das Konto zum Administrator, wenn es noch keinen gibt (in einer Transaktion, also auch bei parallelen Anfragen nur einer). */
export async function promoteFirstUser(db: Db, userId: number): Promise<boolean> {
  return await db.transaction(async (tx) => {
    if (await hasAdmin(tx)) return false;
    await tx.update(users).set({ isAdmin: true }).where(eq(users.id, userId)).run();
    return true;
  });
}

/**
 * Das erste echte Konto übernimmt den Lernstand und Lernmodus des alten
 * Standardnutzers (ohne Anmeldeweg) und löscht ihn danach.
 */
export async function takeOverLegacyUser(db: Db, userId: number) {
  const legacy = await db
    .select({ id: users.id, learningMode: users.learningMode })
    .from(users)
    .where(and(eq(users.username, LEGACY_DEFAULT_USERNAME), ne(users.id, userId)))
    .get();
  if (!legacy) return;
  if (await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, legacy.id)).get()) return;

  await db.transaction(async (tx) => {
    await tx.update(learningProgress).set({ userId }).where(eq(learningProgress.userId, legacy.id)).run();
    await tx.update(users).set({ learningMode: legacy.learningMode }).where(eq(users.id, userId)).run();
    await tx.delete(users).where(eq(users.id, legacy.id)).run();
  });
}
