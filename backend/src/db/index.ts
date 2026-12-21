import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { config } from "../config.js";
import { syncJlptWords } from "../vocabulary/jlpt.js";
import * as schema from "./schema.js";

export type Db = BetterSQLite3Database<typeof schema>;

/**
 * Öffnet eine SQLite-Datenbank. `":memory:"` erzeugt eine
 * flüchtige Datenbank, z. B. für Tests.
 */
export function createDb(path: string = config.databasePath): Db {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }

  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  return drizzle(sqlite, { schema });
}

export function runMigrations(db: Db) {
  migrate(db, { migrationsFolder: config.migrationsFolder });
  syncJlptWords(db);
}

let defaultDb: Db | undefined;

/** Gemeinsame Datenbankverbindung für App und CLI. */
export function getDb(): Db {
  defaultDb ??= createDb();
  return defaultDb;
}
