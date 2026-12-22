import { existsSync } from "node:fs";
import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { ChainedDictionary, JmdictDictionary, JmnedictDictionary, type Dictionary } from "../lib/japanese/dictionary.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { buildIndex, buildIndexFromFile } from "./build-index.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { syncStudies } from "../study/studies.js";
import { fillMeanings } from "./fill-meanings.js";
import { refreshWords } from "./refresh-words.js";
import { downloadDictionary, latestRelease } from "./release.js";

interface DictionaryPaths {
  dbPath: string;
  jsonPath: string;
}

export interface DictionaryStatus {
  installed: boolean;
  /** Was gerade läuft, z. B. "Downloading JMdict" */
  running: { step: string; percent: number } | null;
  error: string | null;
  /** Importierte Wörter ohne Bedeutung (ohne Funktionswörter und entfernte Wörter) und insgesamt */
  words: { total: number; withoutMeaning: number };
}

export interface DictionaryService {
  /** Geöffnetes Wörterbuch, null solange keins installiert ist */
  readonly current: Dictionary | null;
  /** Wird gerade geladen oder aufbereitet? */
  readonly busy: boolean;
  status(): Promise<DictionaryStatus>;
  /** Öffnet ein vorhandenes Wörterbuch und trägt fehlende Bedeutungen nach. */
  start(): Promise<void>;
  /** Lädt das neueste Wörterbuch. false, wenn schon etwas läuft. */
  install(): boolean;
  /** Für die Ersteinrichtung: lädt es nur, wenn noch keins da ist. */
  installIfMissing(): void;
  /** Wartet auf die laufende Arbeit (für Tests) */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Wörterbuch des Servers. Installation und Nachtragen laufen im Hintergrund,
 * die App bleibt dabei benutzbar.
 */
export function createDictionaryService(options: {
  db: Db;
  jmdict: DictionaryPaths;
  jmnedict: DictionaryPaths;
  languages: readonly string[];
  /** Für das einmalige Nacharbeiten älterer Importe */
  tokenizer?: Tokenizer;
  fetch?: typeof fetch;
}): DictionaryService {
  const { db, jmdict, jmnedict, languages } = options;
  const doFetch = options.fetch ?? fetch;

  let current: Dictionary | null = null;
  let opened: { close(): Promise<void> }[] = [];
  let running: DictionaryStatus["running"] = null;
  let error: string | null = null;
  let work: Promise<void> = Promise.resolve();

  const step = (name: string) => {
    running = { step: name, percent: 0 };
    return (percent: number) => {
      running = { step: name, percent: Math.min(100, percent) };
    };
  };

  async function closeAll() {
    current = null;
    const closing = opened;
    opened = [];
    for (const dictionary of closing) await dictionary.close();
  }

  async function openAll() {
    if (!existsSync(jmdict.dbPath)) return;
    const words = await JmdictDictionary.open({ ...jmdict, languages });
    opened.push(words);
    // JMnedict (Namen) ist optional
    if (!existsSync(jmnedict.dbPath)) {
      current = words;
      return;
    }
    const names = await JmnedictDictionary.open(jmnedict);
    opened.push(names);
    current = new ChainedDictionary([words, names]);
  }

  async function fill() {
    if (!current) return;
    // Vor allem anderen: Hier kommen die Schreibungen her, mit denen auch fillMeanings sucht
    if (options.tokenizer) await refreshWords(db, options.tokenizer, current, step("Checking your words"));
    await fillMeanings(db, current, step("Adding meanings to your words"));
    // Was jetzt eine Bedeutung hat, lässt sich auch lernen
    await syncStudies(db);
  }

  /** Startet eine Arbeit, wenn gerade keine läuft. */
  function run(action: () => Promise<void>): boolean {
    if (running) return false;
    error = null;
    step("Starting");
    work = action()
      .catch((e: unknown) => {
        error = e instanceof Error ? e.message : String(e);
        console.error("Dictionary:", e);
      })
      .finally(() => {
        running = null;
      });
    return true;
  }

  function install() {
    return run(async () => {
      const release = await latestRelease(doFetch);
      try {
        for (const [name, file, { dbPath }] of [
          ["JMdict", release.jmdict, jmdict],
          ["JMnedict", release.jmnedict, jmnedict],
        ] as const) {
          const content = await downloadDictionary(doFetch, file, step(`Downloading ${name}`));
          const onProgress = step(`Preparing ${name}`);
          // Erst jetzt schließen, bis hierhin bleibt ein vorhandenes Wörterbuch benutzbar
          await closeAll();
          await buildIndex(dbPath, content, onProgress);
        }
      } finally {
        await closeAll();
        await openAll();
      }
      await fill();
    });
  }

  return {
    get current() {
      return current;
    },
    get busy() {
      return running !== null;
    },

    async status() {
      const functionWords = sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `);
      const [words] = await db.rows<{ total: number; withoutMeaning: number }>(sql`
        SELECT count(*) AS total,
          count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = l.id)) AS "withoutMeaning"
        FROM lemmas l
        WHERE NOT l.removed AND l.pos NOT IN (${functionWords})
          AND EXISTS (SELECT 1 FROM word_forms wf JOIN occurrences o ON o.form_id = wf.id WHERE wf.lemma_id = l.id)
      `);
      return { installed: current !== null, running, error, words };
    },

    async start() {
      // Von Hand abgelegte JSON-Dateien brauchen zuerst einen Index
      const pending = [
        { name: "JMdict", ...jmdict },
        { name: "JMnedict", ...jmnedict },
      ].filter(({ dbPath, jsonPath }) => !existsSync(dbPath) && existsSync(jsonPath));
      if (pending.length === 0) await openAll();
      if (pending.length === 0 && !current) {
        console.warn("No dictionary installed. Words have no meanings until an admin downloads it under Server settings > Dictionary.");
        return;
      }
      run(async () => {
        for (const { name, dbPath, jsonPath } of pending) {
          await buildIndexFromFile(dbPath, jsonPath, step(`Preparing ${name}`));
        }
        if (pending.length > 0) await openAll();
        await fill();
      });
    },

    install,
    installIfMissing() {
      if (!current) install();
    },

    idle: () => work,
    close: closeAll,
  };
}
