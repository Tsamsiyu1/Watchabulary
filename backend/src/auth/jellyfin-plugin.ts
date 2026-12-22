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
 * - POST /set-password      Passwort für ein Nur-Jellyfin-Konto festlegen
 *
 * Szenen, Bilder und Importe laufen nicht über diese Konten, sondern über das gemeinsame (server/settings.ts).
 */
export function watchabulary(options: {
  jellyfin: () => JellyfinClient | null;
  jellyfinConnected: () => boolean;
  allowRegistration: () => boolean;
  /** Anmeldung mit Passwort oder Jellyfin erlaubt? */
  passwordLogin: boolean;
  /** Name und Adresse für die OIDC-Anmeldung, null ohne Anbieter */
  oidc: { name: string; url: string | null } | null;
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
          jellyfin: jellyfin ? { url: jellyfin.url, connected: options.jellyfinConnected() } : null,
          oidc: options.oidc,
          passwordLogin: options.passwordLogin,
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
          if (!account) {
            // Erste Anmeldung: Konto ohne eigenes Passwort anlegen
            const username = await uniqueUsername(
              async (name) => (await ctx.context.adapter.findOne({ model: "user", where: [{ field: "username", value: name }] })) !== null,
              `jf-${result.userName}`,
            );
            const user = await adapter.createUser(
              {
                name: result.userName,
                email: placeholderEmail(username),
                username,
                displayUsername: username,
              },
              { method: "jellyfin" },
            );
            account = await adapter.linkAccount({ ...key, userId: user.id });
          }

          const user = await adapter.findUserById(account.userId);
          if (!user) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Account not found" });
          const session = await adapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ token: session.token, user });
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

/** Gültiger, noch freier Benutzername, möglichst nah am gewünschten. */
export async function uniqueUsername(isTaken: (name: string) => Promise<boolean>, wanted: string): Promise<string> {
  const cleaned = wanted.toLowerCase().replace(/[^a-z0-9_.]/g, "_").slice(0, 28);
  const base = cleaned.length >= 3 && /[a-z0-9]/.test(cleaned) ? cleaned : "user";
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? base : `${base}_${i}`;
    if (!(await isTaken(candidate))) return candidate;
  }
}
