import { PGlite, types } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import { config } from "../../src/config.js";
import { singleConnection, type Driver } from "../../src/db/driver.js";
import { createDb, databaseFrom, runMigrations, type Db } from "../../src/db/index.js";
import { PostgresDialect, postgresParsers } from "../../src/db/postgres.js";

/** Postgres im selben Prozess, damit die Tests ohne Server laufen. */
async function openPglite(): Promise<Driver> {
  const pglite = await PGlite.create();
  const options = {
    parsers: postgresParsers,
    // Der echte Treiber schickt alles als Text, PGlite prüft den Typ
    serializers: { [types.BOOL]: (value: unknown) => (Number(value) ? "t" : "f") },
  };
  return {
    name: "postgres",
    dialect: new PostgresDialect(),
    ...singleConnection(
      {
        async execute(text, params, rows) {
          const result = await pglite.query(text, params, { ...options, rowMode: rows });
          return { rows: result.rows, changes: result.affectedRows ?? 0 };
        },
      },
      "BEGIN",
    ),
    migrate: () => migrate(drizzle(pglite), { migrationsFolder: config.migrations.postgres }),
    close: () => pglite.close(),
  };
}

let postgres: Db | undefined;

async function emptyPostgres(): Promise<Db> {
  // Die Datenbank hinter TEST_DATABASE_URL wird bei jedem Test geleert
  const url = process.env.TEST_DATABASE_URL;
  postgres ??= url ? createDb(url) : databaseFrom(await openPglite());
  for (const schema of ["public", "drizzle"]) await postgres.run(sql.raw(`DROP SCHEMA IF EXISTS ${schema} CASCADE`));
  await postgres.run(sql`CREATE SCHEMA public`);
  return postgres;
}

const usePostgres = process.env.MODE === "postgres" || Boolean(process.env.TEST_DATABASE_URL);

/** Datenbank ohne Tabellen, zum Testen von Migrationen */
export const createEmptyDb = async (): Promise<Db> => (usePostgres ? await emptyPostgres() : createDb(":memory:"));

/** Leere Datenbank für einen Test: SQLite, mit `npm run test:postgres` Postgres. */
export async function createTestDb(): Promise<Db> {
  const db = await createEmptyDb();
  await runMigrations(db);
  return db;
}
