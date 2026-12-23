import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { apiTokens } from "../db/schema.js";

/**
 * Persönliches API-Token, höchstens eins je Nutzer. Es öffnet nur die Abfrage der eigenen Zahlen
 * (server/api-token-routes.ts), nicht die übrige API.
 */
const PREFIX = "wb_";

// Das Token ist zufällig und lang, deshalb reicht ein schneller Hash ohne Salz
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export async function getApiToken(db: Db, userId: number): Promise<{ createdAt: Date } | null> {
  return (await db.select({ createdAt: apiTokens.createdAt }).from(apiTokens).where(eq(apiTokens.userId, userId)).get()) ?? null;
}

/** Erzeugt ein neues Token und gibt es einmalig zurück. Ein bisheriges gilt ab dann nicht mehr. */
export async function createApiToken(db: Db, userId: number, timeZone: string): Promise<{ token: string; createdAt: Date }> {
  const token = PREFIX + randomBytes(32).toString("base64url");
  const row = await db.transaction(async (tx) => {
    await tx.delete(apiTokens).where(eq(apiTokens.userId, userId)).run();
    return await tx.insert(apiTokens).values({ userId, tokenHash: hashOf(token), timeZone }).returning({ createdAt: apiTokens.createdAt }).get();
  });
  return { token, createdAt: row!.createdAt };
}

export async function deleteApiToken(db: Db, userId: number) {
  await db.delete(apiTokens).where(eq(apiTokens.userId, userId)).run();
}

/** Wem das Token gehört, null bei unbekanntem oder abgeschaltetem Token */
export async function findApiToken(db: Db, token: string): Promise<{ userId: number; timeZone: string } | null> {
  return (
    (await db
      .select({ userId: apiTokens.userId, timeZone: apiTokens.timeZone })
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashOf(token)))
      .get()) ?? null
  );
}
