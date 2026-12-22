import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";

const db = getDb();
await runMigrations(db);
await db.close();
console.log(`Migrations applied: ${config.databaseUrl ? "Postgres" : config.databasePath}`);
