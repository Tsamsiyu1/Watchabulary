import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";
import { createDictionaryService } from "../dictionary/service.js";
import { Tokenizer } from "../lib/japanese/tokenize.js";
import { createAuth } from "../auth/auth.js";
import { createPushSender } from "../reminders/push.js";
import { startReminders } from "../reminders/reminders.js";
import { buildApp } from "./app.js";
import { createServerSettings } from "./settings.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

const db = getDb();
await runMigrations(db);

const tokenizer = await Tokenizer.create();
const dictionary = createDictionaryService({
  db,
  jmdict: config.jmdict,
  jmnedict: config.jmnedict,
  kanjidic: config.kanjidic,
  wikdictPath: config.wikdictPath,
  languages: config.meaningLanguages,
  tokenizer,
});
await dictionary.start();

const settings = await createServerSettings(db, { env: config.settingsFromEnv });
const push = createPushSender(db);

const app = await buildApp({
  db,
  tokenizer,
  // Getter: Das Wörterbuch kann im laufenden Betrieb dazukommen
  get dictionary() {
    return dictionary.current;
  },
  get englishDictionary() {
    return dictionary.english;
  },
  dictionaryService: dictionary,
  staticDir: config.staticDir,
  settings,
  push,
  // Getter: Der Admin kann das alles im laufenden Betrieb ändern
  get jellyfin() {
    return settings.jellyfin;
  },
  get jellyfinSession() {
    return settings.jellyfinSession;
  },
  get tmdb() {
    return settings.tmdb;
  },
  get subtitleProviders() {
    return settings.subtitleProviders;
  },
  get deepl() {
    return settings.deepl;
  },
  get bookorbit() {
    return settings.bookorbit;
  },
  auth: createAuth({
    db,
    secret: config.authSecret,
    baseURL: config.baseUrl,
    trustedOrigins: config.trustedOrigins,
    get jellyfin() {
      return settings.jellyfin;
    },
    get jellyfinConnected() {
      return settings.jellyfinSession !== null;
    },
    get allowRegistration() {
      return settings.values.allowRegistration;
    },
    get oidc() {
      return settings.oidc;
    },
    passwordLogin: config.passwordLogin,
    secureCookies: config.secureCookies,
  }),
  logger: true,
});

const stopReminders = startReminders(db, push, (error) => app.log.warn({ err: error }, "Reminder failed"));

const shutdown = async () => {
  await stopReminders();
  await app.close();
  tokenizer.close();
  await dictionary.close();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port, host });
