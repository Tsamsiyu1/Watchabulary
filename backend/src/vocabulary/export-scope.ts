import { eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { mediaUnits } from "../db/schema.js";

/** Wovon die Wörter exportiert werden: Serie, Film oder Buch, mit `season` nur eine Staffel (null = Folgen ohne Staffel), oder eine Folge */
export type ExportScope = { mediaId: number; season?: number | null } | { mediaUnitId: number };

const id = z.coerce.number().int().positive();

/** `media`, dazu `season` ("none" = Folgen ohne Staffel), oder `unit`. Ohne beides alles. */
export const exportScopeSchema = z
  .object({ media: id.optional(), season: z.union([z.literal("none"), z.coerce.number().int().min(0)]).optional(), unit: id.optional() })
  .refine(({ media, season, unit }) => (unit === undefined || media === undefined) && (season === undefined || media !== undefined))
  .transform(({ media, season, unit }): ExportScope | undefined => {
    if (unit !== undefined) return { mediaUnitId: unit };
    return media === undefined ? undefined : { mediaId: media, season: season === "none" ? null : season };
  });

/** Folgen und Kapitel, die dazugehören, als Bedingung für media_units */
export function inScope(scope: ExportScope): SQL {
  if ("mediaUnitId" in scope) return eq(mediaUnits.id, scope.mediaUnitId);
  const ofMedia = eq(mediaUnits.mediaId, scope.mediaId);
  if (scope.season === undefined) return ofMedia;
  return sql`${ofMedia} AND ${scope.season === null ? isNull(mediaUnits.season) : eq(mediaUnits.season, scope.season)}`;
}

export const scopeExists = async (db: Db, scope: ExportScope): Promise<boolean> =>
  Boolean(await db.select({ id: mediaUnits.id }).from(mediaUnits).where(inScope(scope)).limit(1).get());
