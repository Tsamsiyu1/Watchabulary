import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";

/** Sitzungen laufen nach 30 Tagen ab. */
export const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Legt eine Sitzung an und gibt das Token für das Cookie zurück. */
export function createSession(db: Db, userId: number): { token: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  db.insert(sessions).values({ tokenHash: hashToken(token), userId, expiresAt }).run();
  return { token, expiresAt };
}

export function getSessionUser(db: Db, token: string) {
  return (
    db
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
      .get() ?? null
  );
}

export function deleteSession(db: Db, token: string) {
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

export function deleteExpiredSessions(db: Db) {
  db.delete(sessions).where(lt(sessions.expiresAt, new Date())).run();
}
