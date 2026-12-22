import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";

runMigrations(getDb());
console.log(`Migrations applied: ${config.databasePath}`);
