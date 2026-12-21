import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";

runMigrations(getDb());
console.log(`Migrationen angewendet: ${config.databasePath}`);
