import { sql, type SQL } from "drizzle-orm";

import { mediaUnits } from "../db/schema.js";

/**
 * Bedingung auf media_units: Der Nutzer lernt die Folge oder den Film mit „+ Study“. Videos zeigt die App nur aus
 * solchen, damit niemand Szenen aus etwas sieht, das er noch nicht schauen will. Ausnahme ist
 * der JLPT-Modus (ReviewScope.allVideos).
 */
export const isStudied = (userId: number): SQL => sql`EXISTS (
  SELECT 1 FROM studies AS study
  WHERE study.user_id = ${userId} AND study.media_id = ${mediaUnits.mediaId} AND (
    study.kind = 'series'
    OR (study.kind = 'season' AND coalesce(study.season, -1) = coalesce(${mediaUnits.season}, -1))
    OR (study.kind = 'episode' AND study.media_unit_id = ${mediaUnits.id})
  )
)`;
