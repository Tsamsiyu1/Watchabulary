import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { username } from "better-auth/plugins";
import { and, eq, ne } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { accounts, learningProgress, sessions, users, verifications } from "../db/schema.js";
import type { JellyfinClient } from "../jellyfin/client.js";
import { placeholderEmail, watchabulary } from "./jellyfin-plugin.js";

/** Bis Version 0.1 gab es nur diesen Nutzer ohne Passwort. */
export const LEGACY_DEFAULT_USERNAME = "default";
export const MIN_PASSWORD_LENGTH = 8;
export const AUTH_BASE_PATH = "/api/auth";
/** Setzt der Server selbst (server/app.ts), damit die Begrenzung der Anmeldeversuche je Adresse zählt */
export const CLIENT_IP_HEADER = "x-watchabulary-client-ip";

export interface AuthOptions {
  db: Db;
  /** Geheimnis zum Signieren der Cookies */
  secret: string;
  /** Öffentliche Adresse der App, z. B. https://watchabulary.example.org (leer: aus der Anfrage) */
  baseURL?: string;
  /** Weitere erlaubte Herkunftsadressen, z. B. der Vite-Entwicklungsserver */
  trustedOrigins?: string[];
  jellyfin?: JellyfinClient | null;
  allowRegistration?: boolean;
  secureCookies?: boolean;
  /** Ersteinrichtung: Das erste Admin-Konto wurde angelegt */
  onSetup?: () => void;
  /** Begrenzung fehlgeschlagener Anmeldeversuche (in Tests aus) */
  rateLimit?: boolean;
}

export function createAuth(options: AuthOptions) {
  const { db } = options;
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
      accountLinking: { enabled: true },
    },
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
      watchabulary({ jellyfin, allowRegistration, setupRequired: async () => !(await hasAdmin(db)) }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        // Das Admin-Konto lässt sich auch bei abgeschalteter Registrierung anlegen
        if (!allowRegistration() && (await hasAdmin(db))) {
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
        body.email ||= placeholderEmail(name);
        body.name ||= name;
      }),
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await takeOverLegacyUser(db, Number(user.id));
            if (await promoteFirstUser(db, Number(user.id))) options.onSetup?.();
          },
        },
      },
    },
  });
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
