import { existsSync } from "node:fs";

import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";
import {
  ChainedDictionary,
  JmdictDictionary,
  JmnedictDictionary,
  type Dictionary,
} from "../lib/japanese/dictionary.js";
import { Tokenizer } from "../lib/japanese/tokenize.js";
import { createAuth } from "../auth/auth.js";
import { buildApp } from "./app.js";
import { createServerSettings } from "./settings.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

const db = getDb();
runMigrations(db);

const tokenizer = await Tokenizer.create();
const closers: { close(): Promise<void> }[] = [];

async function openDictionary(): Promise<Dictionary | null> {
  if (!existsSync(config.jmdict.jsonPath) && !existsSync(config.jmdict.dbPath)) {
    console.warn(`No JMdict found (${config.jmdict.jsonPath}). Imports will have no meanings.`);
    return null;
  }

  const jmdict = await JmdictDictionary.open({ ...config.jmdict, languages: config.meaningLanguages, verbose: true });
  closers.push(jmdict);

  if (!existsSync(config.jmnedict.jsonPath) && !existsSync(config.jmnedict.dbPath)) return jmdict;

  const jmnedict = await JmnedictDictionary.open({ ...config.jmnedict, verbose: true });
  closers.push(jmnedict);
  return new ChainedDictionary([jmdict, jmnedict]);
}

const settings = createServerSettings(db, { env: config.settingsFromEnv });

const app = await buildApp({
  db,
  tokenizer,
  dictionary: await openDictionary(),
  staticDir: config.staticDir,
  settings,
  // Getter: Der Admin kann beides im laufenden Betrieb ändern
  get jellyfin() {
    return settings.jellyfin;
  },
  get tmdb() {
    return settings.tmdb;
  },
  auth: createAuth({
    db,
    secret: config.authSecret,
    baseURL: config.baseUrl,
    trustedOrigins: config.trustedOrigins,
    get jellyfin() {
      return settings.jellyfin;
    },
    get allowRegistration() {
      return settings.values.allowRegistration;
    },
    secureCookies: config.secureCookies,
  }),
  logger: true,
});

const shutdown = async () => {
  await app.close();
  tokenizer.close();
  for (const closer of closers) await closer.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port, host });
