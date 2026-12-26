import { readFileSync } from "node:fs";
import { join } from "node:path";

import { eq, getTableName, is, sql } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { beforeEach, describe, expect, it } from "vitest";

import { config } from "../src/config.js";
import { copiedTables, copyDatabase } from "../src/db/copy.js";
import { createDb, runMigrations, type Db } from "../src/db/index.js";
import * as schema from "../src/db/schema.js";
import { learningProgress, lemmas, pushDevices, reviewLogs, serverSettings, users, wordForms } from "../src/db/schema.js";
import { reminderSettingsSchema } from "../src/reminders/settings.js";
import { createTestDb } from "./helpers/db.js";

const tables = Object.values(schema).filter((value) => is(value, SQLiteTable)) as SQLiteTable[];

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

/** Spalten und Indizes, wie sie die Migrationen angelegt haben. */
async function structure(table: string) {
  if (db.kind === "sqlite") {
    const columns = await db.rows<{ name: string; type: string; notnull: number; pk: number }>(
      sql`SELECT name, type, "notnull", pk FROM pragma_table_info(${table})`,
    );
    const indexes = await db.rows<{ name: string; unique: number }>(
      sql`SELECT name, "unique" FROM pragma_index_list(${table}) WHERE name NOT LIKE 'sqlite_%'`,
    );
    return { columns: columns.map((c) => ({ name: c.name, required: Boolean(c.notnull || c.pk) })), indexes };
  }
  const columns = await db.rows<{ name: string; required: number }>(sql`
    SELECT column_name AS name, is_nullable = 'NO' AS required FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}`);
  const indexes = await db.rows<{ name: string; unique: number }>(sql`
    SELECT c.relname AS name, i.indisunique AS "unique" FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid
    WHERE t.relname = ${table} AND NOT i.indisprimary`);
  return { columns: columns.map((c) => ({ name: c.name, required: Boolean(c.required) })), indexes };
}

const byName = <T extends { name: string }>(list: T[]) => [...list].sort((a, b) => (a.name < b.name ? -1 : 1));

describe("Migrationen", () => {
  // Es gibt zwei Ordner mit Migrationen, drizzle/ und drizzle-postgres/. Wer in einem etwas vergisst, merkt es hier.
  it.each(tables.map((table) => [getTableName(table), table] as const))("%s entspricht schema.ts", async (name, table) => {
    const wanted = getTableConfig(table);
    const found = await structure(name);
    const keys = wanted.primaryKeys.flatMap((key) => key.columns.map((column) => column.name));
    expect(byName(found.columns)).toEqual(
      byName(wanted.columns.map((c) => ({ name: c.name, required: c.notNull || c.primary || keys.includes(c.name) }))),
    );
    expect(byName(found.indexes.map((i) => ({ name: i.name, unique: Boolean(i.unique) })))).toEqual(
      byName([
        ...wanted.indexes.map((i) => ({ name: i.config.name, unique: Boolean(i.config.unique) })),
        ...wanted.columns.filter((c) => c.isUnique).map((c) => ({ name: c.uniqueName!, unique: true })),
      ]),
    );
  });

  it("lassen sich zweimal ausführen", async () => {
    await runMigrations(db);
  });

  it.each([
    [true, null, { watchVideos: true, maxAge: null }],
    [true, 12, { watchVideos: true, maxAge: 12 }],
    [false, 12, { watchVideos: false, maxAge: 12 }],
    [false, null, null],
  ])("übernehmen den alten Schalter für ganze Folgen (%s, Standard bis Alter %s)", async (watchForEveryone, maxAge, expected) => {
    await db.insert(users).values({ username: "a" }).run();
    await db.insert(serverSettings).values({ key: "watchForEveryone", value: watchForEveryone }).run();
    if (maxAge) await db.insert(serverSettings).values({ key: "defaultAccess", value: { libraries: null, maxAge, allowUnrated: false, titles: [] } }).run();

    const file = db.kind === "sqlite" ? "0025_user_permissions.sql" : "0015_user_permissions.sql";
    const statements = readFileSync(join(config.migrations[db.kind], file), "utf8").split("--> statement-breakpoint");
    // Die Spalten gibt es schon
    for (const statement of statements.filter((text) => !text.includes("ALTER TABLE"))) await db.run(sql.raw(statement));

    expect((await db.select().from(users).get())!.watchVideos).toBe(watchForEveryone);
    const settings = await db.select().from(serverSettings).all();
    expect(settings).toEqual(expected ? [{ key: "defaultAccess", value: { libraries: null, allowUnrated: false, titles: [], exportMedia: true, ...expected } }] : []);
  });
});

describe("Ersteinrichtung", () => {
  it("bleibt Konten erspart, die schon eine Sprache gewählt hatten", async () => {
    await db.insert(users).values([{ username: "alt", nativeLanguage: "de" }, { username: "neu" }]).run();

    const file = db.kind === "sqlite" ? "0030_setup_done.sql" : "0020_setup_done.sql";
    const statements = readFileSync(join(config.migrations[db.kind], file), "utf8").split("--> statement-breakpoint");
    // Die Spalte gibt es schon
    for (const statement of statements.filter((text) => !text.includes("ALTER TABLE"))) await db.run(sql.raw(statement));

    expect(await db.select({ username: users.username, setupDone: users.setupDone }).from(users).orderBy(users.id).all()).toEqual([
      { username: "alt", setupDone: true },
      { username: "neu", setupDone: false },
    ]);
  });
});

describe("Benachrichtigungen", () => {
  it("behalten die Uhrzeit der bisherigen täglichen Erinnerung", async () => {
    await db.insert(users).values({ username: "a" }).run();
    // Zurück zum Stand vor der Migration
    for (const column of ["settings", "state"]) await db.run(sql.raw(`ALTER TABLE push_devices DROP COLUMN ${column}`));
    await db.run(sql.raw("ALTER TABLE push_devices ADD COLUMN remind_at text"));
    await db.run(sql.raw("ALTER TABLE push_devices ADD COLUMN reminded_on text"));
    for (const [endpoint, on] of [["a", "'2027-01-04'"], ["b", "NULL"]]) {
      await db.run(sql.raw(`INSERT INTO push_devices (user_id, endpoint, p256dh, auth, time_zone, created_at, remind_at, reminded_on) SELECT id, '${endpoint}', 'k', 'k', 'Europe/Berlin', 0, '07:15', ${on} FROM users`));
    }
    const file = db.kind === "sqlite" ? "0031_reminder_settings.sql" : "0021_reminder_settings.sql";
    for (const statement of readFileSync(join(config.migrations[db.kind], file), "utf8").split("--> statement-breakpoint")) await db.run(sql.raw(statement));

    const [first, second] = await db.select().from(pushDevices).orderBy(pushDevices.id).all();
    expect(first.settings.daily).toEqual({ on: true, time: "07:15" });
    expect(() => reminderSettingsSchema.parse(first.settings)).not.toThrow();
    expect([first.state, second.state]).toEqual([{ dailyOn: "2027-01-04" }, {}]);
  });
});

describe("Transaktionen", () => {
  const add = (to: Db, username: string) => to.insert(users).values({ username }).run();
  const names = async () => (await db.select().from(users).orderBy(users.id).all()).map((u) => u.username);

  it("nehmen bei einem Fehler alles zurück", async () => {
    await expect(
      db.transaction(async (tx) => {
        await add(tx, "a");
        throw new Error("Abbruch");
      }),
    ).rejects.toThrow("Abbruch");
    await add(db, "b");
    expect(await names()).toEqual(["b"]);
  });

  it("ziehen gleichzeitige Abfragen von außen nicht mit hinein", async () => {
    let entered = () => {};
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const failing = db.transaction(async (tx) => {
      await add(tx, "innen");
      entered();
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error("Abbruch");
    });
    await inside;
    const outside = add(db, "außen");
    await expect(failing).rejects.toThrow("Abbruch");
    await outside;
    expect(await names()).toEqual(["außen"]);
  });

  it("laufen nacheinander", async () => {
    const addIfEmpty = (username: string) =>
      db.transaction(async (tx) => {
        if (await tx.select().from(users).limit(1).get()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await add(tx, username);
      });
    await Promise.all(["a", "b", "c"].map(addIfEmpty));
    expect(await names()).toHaveLength(1);
  });

  it("gehen ineinander auf", async () => {
    await db.transaction(async (tx) => {
      await add(tx, "a");
      await tx.transaction((inner) => add(inner, "b"));
    });
    expect(await names()).toEqual(["a", "b"]);
  });
});

describe("Umzug in eine andere Datenbank", () => {
  it("kopiert alle Tabellen außer den Wortlisten", () => {
    expect(copiedTables.map(getTableName).sort()).toEqual(tables.map(getTableName).filter((name) => !["jlpt_words", "cefr_words"].includes(name)).sort());
  });

  it("behält IDs und Werte und zählt danach weiter", async () => {
    const from = createDb(":memory:");
    await runMigrations(from);
    const addedAt = new Date(1_797_000_000_123);
    await from.insert(users).values({ id: 7, username: "marcel", isAdmin: true }).run();
    await from.insert(serverSettings).values({ key: "allowRegistration", value: false }).run();
    await from.insert(lemmas).values({ id: 3, baseForm: "食べる", pos: "VERB" }).run();
    await from.insert(wordForms).values({ id: 9, lemmaId: 3, surface: "食べました", grammar: ["polite", "past"] }).run();
    await from.insert(learningProgress).values({ id: 5, userId: 7, formId: 9, status: "learning", addedAt, card: { state: 2 } }).run();
    await from.insert(reviewLogs).values({ userId: 7, progressId: 5, rating: 3, state: 0, reviewedAt: new Date(0), log: { a: 1 } }).run();

    await copyDatabase(from, db);
    for (const table of copiedTables) {
      expect(await db.select().from(table).all()).toEqual(await from.select().from(table).all());
    }
    const { id } = await db.insert(users).values({ username: "neu" }).returning({ id: users.id }).get();
    expect(id).toBe(8);
    await expect(copyDatabase(from, db)).rejects.toThrow(/not empty/);
    expect(await db.select().from(users).where(eq(users.id, 7)).get()).toMatchObject({ username: "marcel", isAdmin: true });
    await from.close();
  });
});
