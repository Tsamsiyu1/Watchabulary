import { createAuth, type AuthOptions } from "../../src/auth/auth.js";

/** Better Auth für Tests: festes Geheimnis, keine Ratenbegrenzung. */
export const testAuth = (options: Omit<AuthOptions, "secret">) =>
  createAuth({ secret: "watchabulary-test-secret-0123456789abcdef", baseURL: "http://localhost", rateLimit: false, ...options });

export const ORIGIN = "http://localhost";

/** Cookie-Header aus einer Antwort (nur Name=Wert). */
export function cookieOf(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return list.map((entry) => String(entry).split(";")[0]).join("; ");
}
