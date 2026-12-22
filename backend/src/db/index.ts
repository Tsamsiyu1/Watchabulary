import type { SQL } from "drizzle-orm";
import { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import { SQLiteRemoteSession } from "drizzle-orm/sqlite-proxy/session";
import { AsyncLocalStorage } from "node:async_hooks";

import { config } from "../config.js";
import { syncJlptWords } from "../vocabulary/jlpt.js";
import type { Connection, Driver } from "./driver.js";
import { openPostgres } from "./postgres.js";
import type * as schema from "./schema.js";
import { openSqlite } from "./sqlite.js";

type Queries = Omit<SqliteRemoteDatabase<typeof schema>, "transaction" | "batch">;

/**
 * Die Datenbank, SQLite oder Postgres. Alle Abfragen im Code gelten für beide,
 * was sich unterscheidet, steckt in sqlite.ts und postgres.ts.
 */
export interface Db extends Queries {
  readonly kind: Driver["name"];
  /** Eigenes SQL. Wahrheitswerte kommen aus beiden Datenbanken als 0 und 1. */
  rows<T>(query: SQL): Promise<T[]>;
  /**
   * Alles oder nichts, und immer nur eine Transaktion zur Zeit: Was darin
   * geprüft wurde, gilt beim Schreiben noch. Ein Aufruf in einer laufenden
   * Transaktion gehört zu ihr.
   */
  transaction<T>(action: (tx: Db) => Promise<T>): Promise<T>;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/** Baut aus einem Treiber die Datenbank für die App. */
export function databaseFrom(driver: Driver): Db {
  // Merkt sich, welche Abfragen zu einer Transaktion gehören
  const current = new AsyncLocalStorage<{ connection: Connection; open: boolean }>();
  const connection = (): Connection => {
    const transaction = current.getStore();
    return transaction?.open ? transaction.connection : driver;
  };

  const session = new SQLiteRemoteSession(
    async (sql, params, method) => {
      const { rows, changes } = await connection().execute(sql, params, "array");
      // "get" erwartet die Zeile selbst, `changes` liest Better Auth
      return { rows: method === "get" ? (rows[0] as unknown[]) : rows, changes };
    },
    driver.dialect,
    undefined,
  );
  const queries = new SqliteRemoteDatabase("async", driver.dialect, session as never, undefined);

  const db: Db = Object.assign(queries as unknown as Queries, {
    kind: driver.name,
    async rows<T>(query: SQL): Promise<T[]> {
      const { sql, params } = driver.dialect.sqlToQuery(query);
      return (await connection().execute(sql, params, "object")).rows as T[];
    },
    async transaction<T>(action: (tx: Db) => Promise<T>): Promise<T> {
      if (current.getStore()?.open) return action(db);
      return driver.transaction(async (own) => {
        const transaction = { connection: own, open: true };
        try {
          return await current.run(transaction, () => action(db));
        } finally {
          transaction.open = false;
        }
      });
    },
    migrate: () => driver.migrate(),
    close: () => driver.close(),
  });
  return db;
}

/**
 * Öffnet eine Datenbank: eine Adresse mit postgres:// oder den Pfad einer
 * SQLite-Datei. `":memory:"` erzeugt eine flüchtige SQLite-Datenbank.
 */
export function createDb(target: string = config.databaseUrl ?? config.databasePath): Db {
  return databaseFrom(/^postgres(ql)?:\/\//.test(target) ? openPostgres(target) : openSqlite(target));
}

export async function runMigrations(db: Db) {
  await db.migrate();
  await syncJlptWords(db);
}

let defaultDb: Db | undefined;

/** Gemeinsame Datenbankverbindung für App und CLI. */
export function getDb(): Db {
  defaultDb ??= createDb();
  return defaultDb;
}
