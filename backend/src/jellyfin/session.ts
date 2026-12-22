import { and, eq } from "drizzle-orm";

import { JELLYFIN_PROVIDER } from "../auth/jellyfin-plugin.js";
import type { Db } from "../db/index.js";
import { accounts } from "../db/schema.js";
import type { JellyfinSession } from "./client.js";

/** Jellyfin-Zugang eines Nutzers aus seiner Kontoverknüpfung, sonst null. */
export async function getJellyfinSession(db: Db, userId: number): Promise<JellyfinSession | null> {
  const row = await db
    .select({ accountId: accounts.accountId, accessToken: accounts.accessToken })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, JELLYFIN_PROVIDER)))
    .get();
  return row?.accessToken ? { userId: row.accountId, accessToken: row.accessToken } : null;
}
