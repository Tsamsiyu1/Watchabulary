/**
 * Übernimmt die Daten aus der SQLite-Datei (DATABASE_PATH) in die leere
 * Postgres-Datenbank (DATABASE_URL). Die SQLite-Datei bleibt stehen.
 *
 *   npm run db:copy-to-postgres
 */
import { existsSync } from "node:fs";

import { config } from "../config.js";
import { copyDatabase } from "../db/copy.js";
import { createDb, runMigrations } from "../db/index.js";

if (!config.databaseUrl) {
  console.error("Set DATABASE_URL to the Postgres database that should receive the data.");
  process.exit(1);
}
if (!existsSync(config.databasePath)) {
  console.error(`No SQLite database found at ${config.databasePath}`);
  process.exit(1);
}

const sqlite = createDb(config.databasePath);
const postgres = createDb(config.databaseUrl);
try {
  await runMigrations(sqlite);
  await runMigrations(postgres);
  await copyDatabase(sqlite, postgres, (table, rows) => console.log(`${table}: ${rows}`));
  console.log("Done. From now on the app uses Postgres, the SQLite file stays as a backup.");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await sqlite.close();
  await postgres.close();
}
