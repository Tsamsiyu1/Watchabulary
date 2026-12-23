import { createAuthClient } from "better-auth/vue";
import { usernameClient } from "better-auth/client/plugins";
import { ref } from "vue";
import { serverText, t, type MessageKey } from "./i18n";

/** Better-Auth-Client. Der Server läuft unter /api/auth (siehe backend/src/auth/auth.ts). */
export const authClient = createAuthClient({
  baseURL: `${window.location.origin}/api/auth`,
  plugins: [usernameClient()],
});

export interface User {
  id: number;
  username: string;
  displayName: string;
  hasPassword: boolean;
  oidcLinked: boolean;
  isAdmin: boolean;
}

export interface AuthConfig {
  /** Erster Start: Es gibt noch kein Admin-Konto */
  setupRequired: boolean;
  registration: boolean;
  /** connected: Ein Admin hat das Jellyfin-Konto angemeldet, über das alle Szenen laufen */
  jellyfin: { url: string; connected: boolean } | null;
  /** Anmeldung über OpenID Connect. `url`: Adresse, zu der der Anbieter zurückleitet */
  oidc: { name: string; url: string | null } | null;
  /** false: Anmeldung nur über OIDC (PASSWORD_LOGIN) */
  passwordLogin: boolean;
}

/** Angemeldeter Nutzer, `null` wenn abgemeldet, `undefined` solange unbekannt. */
export const currentUser = ref<User | null | undefined>(undefined);
export const authConfig = ref<AuthConfig>({ setupRequired: false, registration: true, jellyfin: null, oidc: null, passwordLogin: true });

/** Eigene Fehlermeldungen zu den Codes von Better Auth. */
const messages: Record<string, MessageKey> = {
  INVALID_USERNAME_OR_PASSWORD: "Wrong username or password",
  INVALID_EMAIL_OR_PASSWORD: "Wrong username or password",
  INVALID_PASSWORD: "Current password is wrong",
  USERNAME_IS_ALREADY_TAKEN: "Username is already taken",
  USERNAME_TOO_SHORT: "Username: at least 3 characters",
  USERNAME_TOO_LONG: "Username: at most 32 characters",
  INVALID_USERNAME: "Username: only letters a–z, digits, _ and .",
  PASSWORD_TOO_SHORT: "Password: at least 8 characters",
  EMAIL_PASSWORD_SIGN_UP_DISABLED: "Registration is disabled",
  TOO_MANY_REQUESTS: "Too many attempts. Please wait a moment.",
};

export class AuthError extends Error {}

/** Wandelt das `{ data, error }` von Better Auth in Wert oder Ausnahme um. */
async function unwrap<T>(call: Promise<{ data: T | null; error: { code?: string; message?: string; status: number } | null }>) {
  const { data, error } = await call;
  if (error) {
    const text = (error.code && messages[error.code]) ?? (error.status === 429 ? messages.TOO_MANY_REQUESTS : undefined);
    throw new AuthError(text ? t(text) : error.message ? serverText(error.message) : t("Error {status}", { status: error.status }));
  }
  return data as T;
}

/** Lädt Nutzer und Anmeldewege neu. */
export async function refreshUser(): Promise<User | null> {
  const session = await unwrap(authClient.getSession());
  if (!session) {
    currentUser.value = null;
    return null;
  }
  const accounts = await unwrap(authClient.listAccounts());
  const user = session.user as typeof session.user & { username?: string; displayUsername?: string; isAdmin?: boolean };
  currentUser.value = {
    id: Number(user.id),
    username: user.username ?? "",
    displayName: user.displayUsername || user.name || user.username || "",
    hasPassword: accounts.some((a) => a.providerId === "credential"),
    oidcLinked: accounts.some((a) => a.providerId === "oidc"),
    isAdmin: user.isAdmin === true,
  };
  return currentUser.value;
}

/** Was der Server anbietet (Registrierung, Jellyfin, Einrichtung) neu laden. */
export async function loadConfig() {
  authConfig.value = await unwrap(authClient.$fetch<AuthConfig>("/app-config"));
}

export async function loadSession(): Promise<User | null> {
  if (currentUser.value !== undefined) return currentUser.value;
  await loadConfig();
  return refreshUser();
}

const post = <T>(path: string, body: object) => unwrap(authClient.$fetch<T>(path, { method: "POST", body }));

export async function signIn(username: string, password: string) {
  await unwrap(authClient.signIn.username({ username, password }));
  return refreshUser();
}

export async function signUp(username: string, password: string) {
  // E-Mail und Name ergänzt der Server (Konten laufen über den Benutzernamen)
  await unwrap(authClient.signUp.email({ username, password } as Parameters<typeof authClient.signUp.email>[0]));
  authConfig.value = { ...authConfig.value, setupRequired: false };
  return refreshUser();
}

export async function signInWithJellyfin(username: string, password: string) {
  await post("/sign-in/jellyfin", { username, password });
  return refreshUser();
}

export async function logout() {
  await unwrap(authClient.signOut());
  currentUser.value = null;
}

/** Fehler, mit denen die OIDC-Anmeldung zurückkommt (?error=…). */
const oidcErrors: Record<string, MessageKey> = {
  access_denied: "Access was denied by the sign-in provider.",
  signup_disabled: "There is no Watchabulary account with your username yet. Please ask an admin.",
  account_already_linked_to_different_user: "This account is already linked to another Watchabulary user.",
  state_mismatch: "The sign-in expired or was started at another address. Please try again.",
};
export const oidcError = (code: unknown) =>
  typeof code === "string" && code ? (oidcErrors[code] ? t(oidcErrors[code]) : t("Sign-in failed ({code}). Please try again or ask an admin.", { code })) : null;

/** Der Anbieter leitet nur zu einer Adresse zurück, das Cookie der Anmeldung muss auch dort liegen. */
export function oidcOtherAddress(): string | null {
  const url = authConfig.value.oidc?.url;
  return url && url !== window.location.origin ? url : null;
}

/** Geht zum OIDC-Anbieter, angemeldet oder verknüpft wird nach der Rückkehr. */
export async function startOidc(action: "sign-in" | "link", callbackURL: string, errorCallbackURL: string) {
  const { url } = await post<{ url: string }>(action === "link" ? "/link-social" : "/sign-in/social", {
    provider: "oidc",
    callbackURL,
    errorCallbackURL,
    disableRedirect: true,
  });
  window.location.assign(url);
}

export async function unlinkOidc() {
  await post("/oidc/unlink", {});
  return refreshUser();
}

/** Passwort ändern, oder bei Nur-Jellyfin-Konten erstmals festlegen. */
export async function savePassword(currentPassword: string | undefined, newPassword: string) {
  if (currentPassword === undefined) await post("/set-password", { newPassword });
  else await unwrap(authClient.changePassword({ currentPassword, newPassword }));
  return refreshUser();
}
