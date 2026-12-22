import { readFileSync } from "node:fs";

/** Laufende Version aus der package.json des Projekts, dazu im Docker-Image der Commit, aus dem es gebaut wurde. */
export function serverVersion(): { version: string; commit: string | null } {
  const { version } = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string };
  return { version, commit: process.env.APP_COMMIT || null };
}
