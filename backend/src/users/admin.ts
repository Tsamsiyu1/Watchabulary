import { and, count, eq, max, ne } from "drizzle-orm";

import type { Auth } from "../auth/auth.js";
import { placeholderEmail } from "../auth/jellyfin-plugin.js";
import type { Db } from "../db/index.js";
import { applyDefaultAccess, listAccess } from "./access.js";
import { accounts, learningProgress, sessions, users } from "../db/schema.js";

/** Fehler der Benutzerverwaltung mit passendem HTTP-Status. */
export class UserAdminError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export async function listUsers(db: Db) {
  const providers = await db.select({ userId: accounts.userId, provider: accounts.providerId }).from(accounts).all();
  const lastActive = new Map(
    (await db
      .select({ userId: sessions.userId, at: max(sessions.updatedAt) })
      .from(sessions)
      .groupBy(sessions.userId)
      .all())
      .map((row) => [row.userId, row.at]),
  );
  const words = new Map(
    (await db
      .select({ userId: learningProgress.userId, count: count() })
      .from(learningProgress)
      .where(ne(learningProgress.status, "new"))
      .groupBy(learningProgress.userId)
      .all())
      .map((row) => [row.userId, row.count]),
  );
  const access = await listAccess(db);
  return (await db
    .select({
      id: users.id,
      username: users.username,
      displayUsername: users.displayUsername,
      isAdmin: users.isAdmin,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      lastLoginMethod: users.lastLoginMethod,
    })
    .from(users)
    .orderBy(users.id)
    .all())
    .map(({ displayUsername, ...user }) => {
      const own = providers.filter((p) => p.userId === user.id).map((p) => p.provider);
      return {
        ...user,
        displayName: displayUsername || user.username,
        /** Letzte offene Sitzung, null nach Abmeldung oder ohne Anmeldung */
        lastActiveAt: lastActive.get(user.id) ?? null,
        words: words.get(user.id) ?? 0,
        hasPassword: own.includes("credential"),
        jellyfinLinked: own.includes("jellyfin"),
        oidcLinked: own.includes("oidc"),
        access: access.get(user.id)!,
      };
    });
}

async function requireUser(db: Db, userId: number) {
  if (!(await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).get())) {
    throw new UserAdminError(404, "User not found");
  }
}

/**
 * Direkt vor dem Schreiben prüfen: Der Handelnde ist noch Admin und nicht
 * selbst betroffen. So bleibt immer ein Admin übrig, auch wenn sich zwei
 * gleichzeitig die Rechte entziehen (sonst wäre die Einrichtung wieder offen).
 */
async function requireOtherAdmin(db: Db, actorId: number, userId: number, action: string) {
  if (actorId === userId) throw new UserAdminError(400, `You cannot ${action} your own account`);
  const actor = await db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, actorId)).get();
  if (!actor?.isAdmin) throw new UserAdminError(403, "Admins only");
}

async function hashPassword(auth: Auth, password: string) {
  const { password: passwords } = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = passwords.config;
  if (password.length < minPasswordLength || password.length > maxPasswordLength) {
    throw new UserAdminError(400, `Password: ${minPasswordLength} to ${maxPasswordLength} characters`);
  }
  return passwords.hash(password);
}

/** Legt ein Konto an, auch wenn die Registrierung abgeschaltet ist. */
export async function createUser(db: Db, auth: Auth, input: { username: string; password: string; isAdmin: boolean }) {
  const displayUsername = input.username.trim();
  const username = displayUsername.toLowerCase();
  if (!/^[a-z0-9_.]{3,32}$/.test(username)) {
    throw new UserAdminError(400, "Username: 3 to 32 characters, only letters a–z, digits, _ and .");
  }
  const password = await hashPassword(auth, input.password);

  return await db.transaction(async (tx) => {
    if (await tx.select({ id: users.id }).from(users).where(eq(users.username, username)).get()) {
      throw new UserAdminError(409, "Username is already taken");
    }
    const user = await tx
      .insert(users)
      .values({ username, displayUsername, name: displayUsername, email: placeholderEmail(username), isAdmin: input.isAdmin })
      .returning({ id: users.id })
      .get();
    const now = new Date();
    await tx.insert(accounts)
      .values({ accountId: String(user.id), providerId: "credential", userId: user.id, password, createdAt: now, updatedAt: now })
      .run();
    await applyDefaultAccess(tx, user.id);
    return user.id;
  });
}

export async function setAdmin(db: Db, actorId: number, userId: number, isAdmin: boolean) {
  await db.transaction(async (tx) => {
    await requireUser(tx, userId);
    await requireOtherAdmin(tx, actorId, userId, "change the role of");
    await tx.update(users).set({ isAdmin }).where(eq(users.id, userId)).run();
  });
}

/** Setzt ein neues Passwort und meldet den Nutzer überall ab. */
export async function resetPassword(db: Db, auth: Auth, actorId: number, userId: number, newPassword: string) {
  await requireUser(db, userId);
  const password = await hashPassword(auth, newPassword);

  await db.transaction(async (tx) => {
    await requireOtherAdmin(tx, actorId, userId, "reset the password of");
    await requireUser(tx, userId);
    const now = new Date();
    const updated = await tx
      .update(accounts)
      .set({ password, updatedAt: now })
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")))
      .returning({ id: accounts.id })
      .get();
    if (!updated) {
      await tx.insert(accounts)
        .values({ accountId: String(userId), providerId: "credential", userId, password, createdAt: now, updatedAt: now })
        .run();
    }
    await tx.delete(sessions).where(eq(sessions.userId, userId)).run();
  });
}

/** Löscht das Konto samt Lernstand (ON DELETE CASCADE). Medien bleiben. */
export async function deleteUser(db: Db, actorId: number, userId: number) {
  await db.transaction(async (tx) => {
    await requireUser(tx, userId);
    await requireOtherAdmin(tx, actorId, userId, "delete");
    await tx.delete(users).where(eq(users.id, userId)).run();
  });
}
