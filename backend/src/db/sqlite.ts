import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { config } from "../config.js";
import { singleConnection, type Driver } from "./driver.js";

/** SQLite-Datei, `":memory:"` für eine flüchtige Datenbank. */
export function openSqlite(path: string): Driver {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });

  const sqlite = new Database(path);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  const connection = singleConnection(
    {
      async execute(sql, params, rows) {
        const statement = sqlite.prepare(sql);
        if (!statement.reader) return { rows: [], changes: statement.run(...params).changes };
        const found = statement.raw(rows === "array").all(...params);
        return { rows: found, changes: found.length };
      },
    },
    "BEGIN IMMEDIATE",
  );

  return {
    name: "sqlite",
    dialect: new SQLiteAsyncDialect(),
    ...connection,
    async migrate() {
      migrate(drizzle(sqlite), { migrationsFolder: config.migrations.sqlite });
    },
    async close() {
      sqlite.close();
    },
  };
}
