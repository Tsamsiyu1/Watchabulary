import type { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";

export interface QueryResult {
  rows: unknown[];
  /** Zahl der geänderten Zeilen */
  changes: number;
}

export interface Connection {
  /** Zeilen als Array (so liest sie Drizzle) oder als Objekt */
  execute(sql: string, params: unknown[], rows: "array" | "object"): Promise<QueryResult>;
}

/** Was SQLite und Postgres unterscheidet. */
export interface Driver extends Connection {
  name: "sqlite" | "postgres";
  dialect: SQLiteAsyncDialect;
  /** Führt `action` auf einer eigenen Verbindung aus, nie zwei gleichzeitig. */
  transaction<T>(action: (connection: Connection) => Promise<T>): Promise<T>;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/** Führt `begin` aus, dann COMMIT oder bei einem Fehler ROLLBACK. */
export async function inTransaction<T>(
  connection: Connection,
  begin: string[],
  action: (connection: Connection) => Promise<T>,
): Promise<T> {
  try {
    for (const statement of begin) await connection.execute(statement, [], "array");
    const result = await action(connection);
    await connection.execute("COMMIT", [], "array");
    return result;
  } catch (error) {
    // Der eigentliche Fehler ist wichtiger als ein gescheitertes ROLLBACK
    await connection.execute("ROLLBACK", [], "array").catch(() => {});
    throw error;
  }
}

/**
 * Für Datenbanken mit nur einer Verbindung: Solange eine Transaktion läuft,
 * warten alle anderen Abfragen, sonst gerieten sie mit hinein.
 */
export function singleConnection(connection: Connection, begin: string): Pick<Driver, "execute" | "transaction"> {
  let running: Promise<void> | null = null;
  return {
    async execute(sql, params, rows) {
      while (running) await running;
      return connection.execute(sql, params, rows);
    },
    async transaction(action) {
      while (running) await running;
      let done = () => {};
      running = new Promise((resolve) => (done = resolve));
      try {
        return await inTransaction(connection, [begin], action);
      } finally {
        running = null;
        done();
      }
    },
  };
}
