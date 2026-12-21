import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import type { JellyfinAuthResult } from "../jellyfin/client.js";
import { hashPassword, verifyPassword } from "./password.js";

/** Bis Version 0.1 gab es nur diesen Nutzer ohne Passwort. */
export const LEGACY_DEFAULT_USERNAME = "default";

export const USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{3,32}$/u;
export const MIN_PASSWORD_LENGTH = 8;

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface PublicUser {
  id: number;
  username: string;
  displayName: string | null;
  hasPassword: boolean;
  jellyfinLinked: boolean;
}

export function getPublicUser(db: Db, id: number): PublicUser | null {
  const row = db.select().from(users).where(eq(users.id, id)).get();
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    hasPassword: row.passwordHash !== "",
    jellyfinLinked: row.jellyfinUserId !== null,
  };
}

/**
 * Legt ein lokales Konto an. Das erste Konto übernimmt den alten
 * Standardnutzer, damit bisheriger Lernstand erhalten bleibt.
 */
export async function register(db: Db, username: string, password: string): Promise<number> {
  const name = username.trim();
  if (!USERNAME_PATTERN.test(name)) {
    throw new AccountError("Benutzername: 3 bis 32 Zeichen, Buchstaben, Zahlen, _ . -", 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new AccountError(`Passwort: mindestens ${MIN_PASSWORD_LENGTH} Zeichen`, 400);
  }

  const taken = db.select({ id: users.id }).from(users).where(eq(users.username, name)).get();
  if (taken) throw new AccountError("Benutzername ist schon vergeben", 409);

  const passwordHash = await hashPassword(password);

  const legacy = db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.username, LEGACY_DEFAULT_USERNAME))
    .get();
  if (legacy && legacy.passwordHash === "") {
    db.update(users).set({ username: name, passwordHash }).where(eq(users.id, legacy.id)).run();
    return legacy.id;
  }

  const [row] = db.insert(users).values({ username: name, passwordHash }).returning({ id: users.id }).all();
  return row.id;
}

/** Prüft Benutzername und Passwort. Gibt die Nutzer-ID oder null zurück. */
export async function login(db: Db, username: string, password: string): Promise<number | null> {
  const row = db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.username, username.trim()))
    .get();

  if (!row || row.passwordHash === "") {
    // Gleiche Laufzeit wie bei einem echten Vergleich, damit man Namen nicht erraten kann
    await verifyPassword(password, DUMMY_HASH);
    return null;
  }
  return (await verifyPassword(password, row.passwordHash)) ? row.id : null;
}

const DUMMY_HASH = await hashPassword("watchabulary-dummy-password");

/**
 * Anmeldung über Jellyfin: Gibt es schon ein verknüpftes Konto, wird es
 * genutzt, sonst wird ein Konto ohne eigenes Passwort angelegt.
 */
export function loginWithJellyfin(db: Db, auth: JellyfinAuthResult): number {
  const linked = db.select({ id: users.id }).from(users).where(eq(users.jellyfinUserId, auth.userId)).get();
  if (linked) {
    db.update(users).set({ jellyfinToken: auth.accessToken }).where(eq(users.id, linked.id)).run();
    return linked.id;
  }

  const [row] = db
    .insert(users)
    .values({
      username: uniqueUsername(db, `jf-${auth.userName}`),
      displayName: auth.userName,
      passwordHash: "",
      jellyfinUserId: auth.userId,
      jellyfinToken: auth.accessToken,
    })
    .returning({ id: users.id })
    .all();
  return row.id;
}

/** Verknüpft ein bestehendes Konto mit einem Jellyfin-Konto. */
export function linkJellyfin(db: Db, userId: number, auth: JellyfinAuthResult) {
  const other = db.select({ id: users.id }).from(users).where(eq(users.jellyfinUserId, auth.userId)).get();
  if (other && other.id !== userId) {
    throw new AccountError("Dieses Jellyfin-Konto ist schon mit einem anderen Konto verknüpft", 409);
  }
  db.update(users)
    .set({ jellyfinUserId: auth.userId, jellyfinToken: auth.accessToken })
    .where(eq(users.id, userId))
    .run();
}

export function unlinkJellyfin(db: Db, userId: number) {
  const user = getPublicUser(db, userId);
  if (user && !user.hasPassword) {
    throw new AccountError("Lege zuerst ein Passwort fest, sonst kannst du dich nicht mehr anmelden", 400);
  }
  db.update(users).set({ jellyfinUserId: null, jellyfinToken: null }).where(eq(users.id, userId)).run();
}

/** Passwort setzen oder ändern. Wer schon eins hat, muss das alte angeben. */
export async function changePassword(db: Db, userId: number, current: string | undefined, next: string) {
  const row = db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).get();
  if (!row) throw new AccountError("Konto nicht gefunden", 404);
  if (row.passwordHash !== "" && !(await verifyPassword(current ?? "", row.passwordHash))) {
    throw new AccountError("Aktuelles Passwort ist falsch", 403);
  }
  if (next.length < MIN_PASSWORD_LENGTH) {
    throw new AccountError(`Passwort: mindestens ${MIN_PASSWORD_LENGTH} Zeichen`, 400);
  }
  db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, userId)).run();
}

function uniqueUsername(db: Db, wanted: string): string {
  const base = wanted.replace(/[^\p{L}\p{N}_.-]/gu, "_").slice(0, 28);
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? base : `${base}-${i}`;
    if (!db.select({ id: users.id }).from(users).where(eq(users.username, candidate)).get()) return candidate;
  }
}
