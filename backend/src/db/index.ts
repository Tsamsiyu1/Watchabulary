import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const sqlite = new Database(
  resolve(__dirname, "../../../data/watchabulary.db"),
);

export const db = drizzle(sqlite, {
  schema,
});