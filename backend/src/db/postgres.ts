import { getTableColumns, is, Param, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { SQLiteAsyncDialect, type SQLiteInsertConfig } from "drizzle-orm/sqlite-core";
import pg from "pg";

import { config } from "../config.js";
import { inTransaction, type Connection, type Driver } from "./driver.js";

/**
 * Die Abfragen baut Drizzle für beide Datenbanken gleich, mit den Tabellen aus
 * schema.ts. Für Postgres anders sind nur die Platzhalter und neue IDs.
 */
export class PostgresDialect extends SQLiteAsyncDialect {
  escapeParam(index: number) {
    return `$${index + 1}`;
  }

  buildInsertQuery(insert: SQLiteInsertConfig): SQL {
    const id = getTableColumns(insert.table).id as { autoIncrement?: boolean } | undefined;
    if (insert.select || !id?.autoIncrement) return super.buildInsertQuery(insert);
    // SQLite vergibt bei NULL eine neue ID, Postgres nur bei DEFAULT
    const values = (insert.values as Record<string, Param | SQL>[]).map((row) =>
      row.id === undefined || (is(row.id, Param) && row.id.value === undefined) ? { ...row, id: sql`default` } : row,
    );
    return super.buildInsertQuery({ ...insert, values });
  }
}

const { builtins } = pg.types;

/** Werte so lesen, wie SQLite sie liefert, denn darauf bauen die Tabellen in schema.ts auf. */
export const postgresParsers: Record<number, (value: string) => unknown> = {
  [builtins.BOOL]: (value) => (value === "t" ? 1 : 0),
  // IDs, Zeiten und Summen bleiben weit unter der Grenze von Number
  [builtins.INT8]: Number,
  [builtins.NUMERIC]: Number,
  [builtins.JSON]: (value) => value,
  [builtins.JSONB]: (value) => value,
};

/** Hält die Transaktionen der App auseinander, auch zwischen Server und CLI. */
const TRANSACTION_LOCK = 7_283_104;

/** `url` wie postgres://nutzer:passwort@host:5432/datenbank. Ohne Passwort gilt PGPASSWORD. */
export function openPostgres(url: string): Driver {
  const pool = new pg.Pool({ connectionString: url });
  // Ohne Zuhörer beendet eine abgerissene Verbindung den ganzen Server
  pool.on("error", (error) => console.error("Postgres:", error.message));

  const types = {
    getTypeParser: (oid: number, format?: "text" | "binary") =>
      postgresParsers[oid] ?? pg.types.getTypeParser(oid, format as "text"),
  } as pg.CustomTypesConfig;
  const on = (client: pg.Pool | pg.PoolClient): Connection => ({
    async execute(text, values, rows) {
      const query = { text, values, types };
      const result = rows === "array" ? await client.query({ ...query, rowMode: "array" }) : await client.query(query);
      return { rows: result.rows, changes: result.rowCount ?? 0 };
    },
  });

  return {
    name: "postgres",
    dialect: new PostgresDialect(),
    ...on(pool),
    async transaction(action) {
      const client = await pool.connect();
      let broken = true;
      try {
        const result = await inTransaction(on(client), ["BEGIN", `SELECT pg_advisory_xact_lock(${TRANSACTION_LOCK})`], action);
        broken = false;
        return result;
      } finally {
        // Nach einem Fehler nicht wiederverwenden: Die Verbindung könnte abgerissen sein
        client.release(broken);
      }
    },
    migrate: () => migrate(drizzle(pool), { migrationsFolder: config.migrations.postgres }),
    close: () => pool.end(),
  };
}
