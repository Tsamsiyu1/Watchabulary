import { createHash } from "node:crypto";

import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import type { GenericOAuthConfig } from "better-auth/plugins";

import { AUTH_BASE_PATH } from "./constants.js";
import { placeholderEmail } from "./jellyfin-plugin.js";

/** Provider-ID der OIDC-Verknüpfung in der Tabelle accounts und in der Callback-Adresse. */
export const OIDC_PROVIDER = "oidc";
export const OIDC_CALLBACK_PATH = `${AUTH_BASE_PATH}/callback/${OIDC_PROVIDER}`;

/** Zugang zu einem OpenID-Connect-Anbieter, z. B. Authentik. */
export interface OidcSettings {
  /** Adresse des Anbieters ohne /.well-known/openid-configuration */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Beschriftung auf der Anmeldeseite */
  name: string;
  /** Legt die erste Anmeldung ein Konto an? */
  allowSignUp: boolean;
  /** Adresse, unter der Nutzer die App aufrufen. Leer: aus der Anfrage */
  publicUrl: string | null;
}

const DISCOVERY_PATH = "/.well-known/openid-configuration";
export const discoveryUrl = (issuer: string) => `${issuer}${DISCOVERY_PATH}`;

/** Nimmt den Issuer oder die ganze Discovery-Adresse an, Authentik zeigt beide an. */
export function normalizeIssuer(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return (trimmed.endsWith(DISCOVERY_PATH) ? trimmed.slice(0, -DISCOVERY_PATH.length) : trimmed).replace(/\/+$/, "");
}

/** Prüft den Anbieter beim Speichern. Liefert eine Fehlermeldung oder null. */
export async function checkOidcIssuer(issuer: string, doFetch: typeof fetch): Promise<string | null> {
  let found: Record<string, unknown> | null = null;
  try {
    const response = await doFetch(discoveryUrl(issuer), { signal: AbortSignal.timeout(8_000) });
    if (response.ok) found = (await response.json()) as Record<string, unknown> | null;
  } catch {
    // nicht erreichbar oder keine JSON-Antwort
  }
  const required = ["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"];
  if (!found || required.some((key) => typeof found[key] !== "string")) return `No OpenID Connect provider found at ${issuer}`;
  // Ohne Signaturschlüssel unterschreibt z. B. Authentik mit dem Client-Secret, das lässt sich nicht über JWKS prüfen
  const algorithms = found.id_token_signing_alg_values_supported;
  if (!Array.isArray(algorithms) || algorithms.every((name) => String(name).startsWith("HS") || name === "none")) {
    return "The provider does not sign its ID tokens with a key. Select a signing key (e.g. RS256) in the provider.";
  }
  return null;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Anfang aller accountId-Werte dieses Anbieters in der Tabelle accounts. */
export const oidcAccountPrefix = (oidc: OidcSettings) => `${oidc.issuer}#`;

/** Konfiguration für das genericOAuth-Plugin. */
export function oidcProvider(
  oidc: OidcSettings,
  lookup: {
    freeUsername: (wanted: string) => Promise<string>;
    /** E-Mail des Kontos mit diesem Benutzernamen, wenn es noch nicht mit dem Anbieter verknüpft ist */
    unlinkedEmail: (username: string) => Promise<string | null>;
  },
): GenericOAuthConfig {
  // Die Nutzer-ID gilt nur bei diesem Anbieter. Nach einem Wechsel darf eine gleiche ID kein fremdes Konto öffnen.
  const accountId = (sub: unknown) => (text(sub) ? `${oidcAccountPrefix(oidc)}${text(sub)}` : "");
  return {
    providerId: OIDC_PROVIDER,
    name: oidc.name,
    discoveryUrl: discoveryUrl(oidc.issuer),
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    scopes: ["openid", "profile", "email"],
    pkce: true,
    requireIdTokenVerification: true,
    redirectURI: oidc.publicUrl ? `${oidc.publicUrl}${OIDC_CALLBACK_PATH}` : undefined,
    disableSignUp: !oidc.allowSignUp,
    // Abmelden gilt nur für Watchabulary, nicht für alle Dienste des Anbieters
    disableProviderLogout: true,
    accountSubject: ({ profile }) => accountId(profile.sub),
    async mapProfileToUser(profile) {
      const wanted = text(profile.preferred_username) || text(profile.nickname) || text(profile.name) || text(profile.email);
      const username = await lookup.freeUsername(wanted.split("@")[0]);
      // Nur der genaue preferred_username zählt, Namen und E-Mails können Nutzer beim Anbieter oft frei wählen
      const existing = await lookup.unlinkedEmail(text(profile.preferred_username).toLowerCase());
      return {
        name: text(profile.name) || username,
        // Better Auth ordnet neue Anmeldungen über die E-Mail zu. Die des Anbieters bleibt deshalb außen vor:
        // Es zählt das Konto mit gleichem Benutzernamen, sonst eine feste Kennung, die zu keinem Konto gehört.
        email: existing ?? placeholderEmail(`oidc-${createHash("sha256").update(accountId(profile.sub)).digest("hex").slice(0, 32)}`),
        emailVerified: false,
        image: undefined,
        username,
        displayUsername: username,
      };
    },
  };
}

/** POST /oidc/unlink: Verknüpfung lösen, solange noch ein anderer Anmeldeweg bleibt. */
export const oidcUnlink = () =>
  ({
    id: "watchabulary-oidc",
    endpoints: {
      unlinkOidc: createAuthEndpoint("/oidc/unlink", { method: "POST", use: [sessionMiddleware] }, async (ctx) => {
        const adapter = ctx.context.internalAdapter;
        const own = await adapter.findAccounts(ctx.context.session.user.id);
        const linked = own.filter((account) => account.providerId === OIDC_PROVIDER);
        if (!linked.length) throw new APIError("BAD_REQUEST", { message: "Your account is not linked" });
        if (own.length === linked.length) {
          throw new APIError("BAD_REQUEST", { message: "Set a password first, otherwise you will not be able to sign in anymore" });
        }
        for (const account of linked) await adapter.deleteAccount(account.id);
        return ctx.json({ linked: false });
      }),
    },
  }) satisfies BetterAuthPlugin;
