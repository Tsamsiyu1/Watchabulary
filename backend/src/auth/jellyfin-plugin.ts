import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import type { JellyfinAuthResult, JellyfinClient } from "../jellyfin/client.js";

/** Provider-ID der Jellyfin-Verknüpfung in der Tabelle accounts. */
export const JELLYFIN_PROVIDER = "jellyfin";

const credentialsBody = z.object({
  username: z.string().min(1),
  password: z.string(),
});

/** Platzhalter-Adresse, weil Better Auth für jedes Konto eine E-Mail verlangt. */
export const placeholderEmail = (username: string) => `${username.toLowerCase()}@users.invalid`;

/**
 * Better-Auth-Plugin für Watchabulary:
 * - GET  /app-config        was die Login-Seite anbieten soll
 * - POST /sign-in/jellyfin  Anmeldung mit Jellyfin-Zugangsdaten
 * - POST /jellyfin/link     angemeldetes Konto mit Jellyfin verknüpfen
 * - POST /set-password      Passwort für ein Nur-Jellyfin-Konto festlegen
 * - POST /jellyfin/unlink    Verknüpfung lösen (nur wenn ein Passwort existiert)
 */
export function watchabulary(options: {
  jellyfin: () => JellyfinClient | null;
  allowRegistration: () => boolean;
  /** Fehlt noch das Admin-Konto? */
  setupRequired: () => Promise<boolean>;
}): BetterAuthPlugin {
  const { allowRegistration, setupRequired } = options;

  async function authenticate(username: string, password: string): Promise<JellyfinAuthResult> {
    const jellyfin = options.jellyfin();
    if (!jellyfin) throw new APIError("NOT_FOUND", { message: "No Jellyfin server configured" });
    let result: JellyfinAuthResult | null;
    try {
      result = await jellyfin.authenticate(username, password);
    } catch (error) {
      throw new APIError("BAD_GATEWAY", { message: (error as Error).message });
    }
    if (!result) throw new APIError("UNAUTHORIZED", { message: "Jellyfin sign-in failed" });
    return result;
  }

  return {
    id: "watchabulary",
    endpoints: {
      appConfig: createAuthEndpoint("/app-config", { method: "GET" }, async (ctx) => {
        const jellyfin = options.jellyfin();
        return ctx.json({
          setupRequired: await setupRequired(),
          registration: allowRegistration(),
          jellyfin: jellyfin ? { url: jellyfin.url } : null,
        });
      }),

      signInJellyfin: createAuthEndpoint(
        "/sign-in/jellyfin",
        { method: "POST", body: credentialsBody },
        async (ctx) => {
          const result = await authenticate(ctx.body.username, ctx.body.password);
          const adapter = ctx.context.internalAdapter;
          const key = { providerId: JELLYFIN_PROVIDER, accountId: result.userId };

          let account = await adapter.findAccountByKey(key);
          if (account) {
            await adapter.updateAccount(account.id, { accessToken: result.accessToken });
          } else {
            // Erste Anmeldung: Konto ohne eigenes Passwort anlegen
            const username = await uniqueUsername(ctx, `jf-${result.userName}`);
            const user = await adapter.createUser(
              {
                name: result.userName,
                email: placeholderEmail(username),
                username,
                displayUsername: username,
              },
              { method: "jellyfin" },
            );
            account = await adapter.linkAccount({ ...key, userId: user.id, accessToken: result.accessToken });
          }

          const user = await adapter.findUserById(account.userId);
          if (!user) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Account not found" });
          const session = await adapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ token: session.token, user });
        },
      ),

      linkJellyfin: createAuthEndpoint(
        "/jellyfin/link",
        { method: "POST", body: credentialsBody, use: [sessionMiddleware] },
        async (ctx) => {
          const result = await authenticate(ctx.body.username, ctx.body.password);
          const adapter = ctx.context.internalAdapter;
          const userId = ctx.context.session.user.id;
          const key = { providerId: JELLYFIN_PROVIDER, accountId: result.userId };

          const existing = await adapter.findAccountByKey(key);
          if (existing && String(existing.userId) !== String(userId)) {
            throw new APIError("CONFLICT", {
              message: "This Jellyfin account is already linked to another account",
            });
          }
          const own = (await adapter.findAccounts(userId)).find((a) => a.providerId === JELLYFIN_PROVIDER);
          if (own && own.accountId !== result.userId) {
            throw new APIError("CONFLICT", { message: "Unlink the existing Jellyfin account first" });
          }

          if (existing) await adapter.updateAccount(existing.id, { accessToken: result.accessToken });
          else await adapter.linkAccount({ ...key, userId, accessToken: result.accessToken });
          return ctx.json({ linked: true });
        },
      ),

      unlinkJellyfin: createAuthEndpoint(
        "/jellyfin/unlink",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const adapter = ctx.context.internalAdapter;
          const own = await adapter.findAccounts(ctx.context.session.user.id);
          const jellyfinAccount = own.find((a) => a.providerId === JELLYFIN_PROVIDER);
          if (!jellyfinAccount) throw new APIError("BAD_REQUEST", { message: "No Jellyfin account linked" });
          if (own.length === 1) {
            throw new APIError("BAD_REQUEST", {
              message: "Set a password first, otherwise you will not be able to sign in anymore",
            });
          }
          await adapter.deleteAccount(jellyfinAccount.id);
          return ctx.json({ linked: false });
        },
      ),

      setInitialPassword: createAuthEndpoint(
        "/set-password",
        { method: "POST", body: z.object({ newPassword: z.string() }), use: [sessionMiddleware] },
        async (ctx) => {
          const { newPassword } = ctx.body;
          const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
          if (newPassword.length < minPasswordLength) {
            throw new APIError("BAD_REQUEST", { message: `Password: at least ${minPasswordLength} characters` });
          }
          if (newPassword.length > maxPasswordLength) {
            throw new APIError("BAD_REQUEST", { message: `Password: at most ${maxPasswordLength} characters` });
          }
          const adapter = ctx.context.internalAdapter;
          const userId = ctx.context.session.user.id;
          if (await adapter.findCredentialAccount(userId)) {
            throw new APIError("BAD_REQUEST", { message: "You already have a password. Change it using your current password." });
          }
          await adapter.linkAccount({
            providerId: "credential",
            accountId: String(userId),
            userId,
            password: await ctx.context.password.hash(newPassword),
          });
          return ctx.json({ status: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

async function uniqueUsername(
  ctx: { context: { adapter: { findOne: (args: { model: string; where: { field: string; value: string }[] }) => Promise<unknown> } } },
  wanted: string,
): Promise<string> {
  const base = wanted.toLowerCase().replace(/[^a-z0-9_.]/g, "_").slice(0, 28);
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? base : `${base}_${i}`;
    const taken = await ctx.context.adapter.findOne({ model: "user", where: [{ field: "username", value: candidate }] });
    if (!taken) return candidate;
  }
}
