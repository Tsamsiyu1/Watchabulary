import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { LANGUAGE_NAMES, learningLanguages, type LearningLanguage } from "../languages.js";
import { openKanjidic, saveKanjidic, type Kanjidic, type KanjidicFile } from "../kanji/kanjidic.js";
import { WikdictDictionary } from "../lib/english/dictionary.js";
import { ChainedDictionary, JmdictDictionary, JmnedictDictionary, type Dictionary } from "../lib/japanese/dictionary.js";
import { FUNCTION_WORD_POS } from "../vocabulary/episode-vocabulary.js";
import { buildIndex, buildIndexFromFile } from "./build-index.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { syncStudies } from "../study/studies.js";
import { fillMeanings } from "./fill-meanings.js";
import { refreshWords } from "./refresh-words.js";
import { downloadDictionary, latestRelease, type DictionaryRelease } from "./release.js";
import { downloadWikdict } from "./wikdict.js";

interface DictionaryPaths {
  dbPath: string;
  jsonPath: string;
}

export interface DictionaryStatus {
  /** Je Lernsprache ein Wörterbuch */
  languages: Record<LearningLanguage, {
    installed: boolean;
    /** Importierte Wörter ohne Bedeutung (ohne Funktionswörter und entfernte Wörter) und insgesamt */
    words: { total: number; withoutMeaning: number };
  }>;
  /** Was gerade läuft, z. B. "Downloading JMdict" */
  running: { step: string; percent: number } | null;
  error: string | null;
}

export interface DictionaryService {
  /** Geöffnetes japanisches Wörterbuch, null solange keins installiert ist */
  readonly current: Dictionary | null;
  /** Dasselbe für Englisch */
  readonly english: Dictionary | null;
  /** Lesungen und Bedeutungen der Kanji, null solange sie nicht geladen sind */
  readonly kanjidic: Kanjidic | null;
  /** Wird gerade geladen oder aufbereitet? */
  readonly busy: boolean;
  status(): Promise<DictionaryStatus>;
  /** Öffnet die vorhandenen Wörterbücher und trägt fehlende Bedeutungen nach. */
  start(): Promise<void>;
  /** Lädt das neueste Wörterbuch. false, wenn schon etwas läuft. */
  install(language: LearningLanguage): boolean;
  /** Wenn jemand die Sprache lernen will: lädt es nur, wenn noch keins da ist. Läuft schon etwas, kommt es danach dran. */
  installIfMissing(language: LearningLanguage): void;
  /** Nach einem Import ohne Wörterbuch: lädt es, falls es noch fehlt, und trägt die Bedeutungen nach. */
  complete(language: LearningLanguage): void;
  /** Sucht für alle Wörter einer Sprache den Eintrag noch einmal. false, wenn schon etwas läuft oder das Wörterbuch fehlt. */
  recheck(language: LearningLanguage): boolean;
  /** Wartet auf die laufende Arbeit */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Wörterbücher des Servers: JMdict, JMnedict und KANJIDIC2 für Japanisch, WikDict für Englisch. Installation und Nachtragen laufen im Hintergrund,
 * die App bleibt dabei benutzbar.
 */
export function createDictionaryService(options: {
  db: Db;
  jmdict: DictionaryPaths;
  jmnedict: DictionaryPaths;
  /** Aufbereitete Datei von KANJIDIC2 und die von Hand abgelegte, ohne Angabe gibt es keine Kanji-Daten */
  kanjidic?: { dataPath: string; jsonPath: string };
  /** Kleinste Zahl an Kanji in der Datei (für Tests) */
  kanjidicMinEntries?: number;
  /** SQLite-Datei von WikDict, null = Englisch ohne Wörterbuch */
  wikdictPath?: string | null;
  /** Kleinste Zahl an Einträgen in der Datei von WikDict (für Tests) */
  wikdictMinEntries?: number;
  languages: readonly string[];
  /** Für das einmalige Nacharbeiten älterer Importe */
  tokenizer?: Tokenizer;
  fetch?: typeof fetch;
}): DictionaryService {
  const { db, jmdict, jmnedict, languages } = options;
  const doFetch = options.fetch ?? fetch;

  let current: Dictionary | null = null;
  let english: WikdictDictionary | null = null;
  let kanjidic: Kanjidic | null = null;
  let opened: { close(): Promise<void> }[] = [];
  let running: DictionaryStatus["running"] = null;
  let error: string | null = null;
  let work: Promise<void> = Promise.resolve();
  /** Wartet, bis die laufende Arbeit fertig ist */
  const queue = new Set<LearningLanguage>();
  let closed = false;

  const step = (name: string) => {
    running = { step: name, percent: 0 };
    return (percent: number) => {
      running = { step: name, percent: Math.min(100, percent) };
    };
  };

  async function closeJapanese() {
    current = null;
    const closing = opened;
    opened = [];
    for (const dictionary of closing) await dictionary.close();
  }

  async function openJapanese() {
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

  async function closeEnglish() {
    await english?.close();
    english = null;
  }

  function openEnglish() {
    if (options.wikdictPath && existsSync(options.wikdictPath)) english = WikdictDictionary.open(options.wikdictPath);
  }

  const dictionaryOf = (language: LearningLanguage): Dictionary | null => (language === "en" ? english : current);

  async function fill(language: LearningLanguage, force = false) {
    const dictionary = dictionaryOf(language);
    if (!dictionary) return;
    // Vor allem anderen: Hier kommen die Schreibungen her, mit denen auch fillMeanings sucht
    if (language === "ja" && options.tokenizer) await refreshWords(db, options.tokenizer, dictionary, step("Checking your words"), { force });
    await fillMeanings(db, language, dictionary, step("Adding meanings to your words"));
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
        // Ein Fehler bei der einen Sprache hält die andere nicht auf
        const [next] = queue;
        if (!next || closed) return;
        queue.delete(next);
        const failed = error;
        complete(next);
        error = failed;
      });
    return true;
  }

  function complete(language: LearningLanguage) {
    if (running) queue.add(language);
    else if (dictionaryOf(language)) run(() => fill(language));
    else install(language);
  }

  const install = (language: LearningLanguage) => run(language === "en" ? installEnglish : installJapanese);

  async function installEnglish() {
    const path = options.wikdictPath;
    if (!path) throw new Error("There is no place to store the English dictionary");
    try {
      await downloadWikdict(doFetch, path, {
        onProgress: step("Downloading WikDict"),
        beforeReplace: closeEnglish,
        minEntries: options.wikdictMinEntries,
      });
    } finally {
      if (!english) openEnglish();
    }
    await fill("en");
  }

  async function useKanjidic(file: KanjidicFile) {
    await saveKanjidic(options.kanjidic!.dataPath, file, options.kanjidicMinEntries);
    kanjidic = await openKanjidic(options.kanjidic!.dataPath);
  }

  async function installKanjidic(release: DictionaryRelease) {
    if (!options.kanjidic) return;
    if (!release.kanjidic) throw new Error("The latest dictionary release has no kanji data");
    await useKanjidic(await downloadDictionary<KanjidicFile>(doFetch, release.kanjidic, step("Downloading KANJIDIC2")));
  }

  /** Beim Start: öffnet die Kanji-Daten. Wer sein Wörterbuch vor der Kanji-Ansicht installiert hat, bekommt sie jetzt nachgeladen. */
  async function prepareKanjidic() {
    if (!options.kanjidic || kanjidic) return;
    try {
      const { jsonPath } = options.kanjidic;
      if (existsSync(jsonPath)) await useKanjidic(JSON.parse(await readFile(jsonPath, "utf8")) as KanjidicFile);
      else if (current) await installKanjidic(await latestRelease(doFetch));
    } catch (e) {
      // Etwa ohne Internet. Alles andere geht trotzdem, der nächste Start versucht es wieder.
      console.warn("Could not load the kanji data:", e instanceof Error ? e.message : e);
    }
  }

  async function installJapanese() {
    const release = await latestRelease(doFetch);
    try {
      for (const [name, file, { dbPath }] of [
        ["JMdict", release.jmdict, jmdict],
        ["JMnedict", release.jmnedict, jmnedict],
      ] as const) {
        const content = await downloadDictionary(doFetch, file, step(`Downloading ${name}`));
        const onProgress = step(`Preparing ${name}`);
        // Erst jetzt schließen, bis hierhin bleibt ein vorhandenes Wörterbuch benutzbar
        await closeJapanese();
        await buildIndex(dbPath, content, onProgress);
      }
    } finally {
      await closeJapanese();
      await openJapanese();
    }
    await fill("ja");
    // Zuletzt, damit ein Fehler hier die Wörter nicht aufhält
    await installKanjidic(release);
  }

  return {
    get current() {
      return current;
    },
    get english() {
      return english;
    },
    get kanjidic() {
      return kanjidic;
    },
    get busy() {
      return running !== null;
    },

    async status() {
      const functionWords = sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `);
      const rows = await db.rows<{ language: string; total: number; withoutMeaning: number }>(sql`
        SELECT l.language, count(*) AS total,
          count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM lemma_meanings lm WHERE lm.lemma_id = l.id)) AS "withoutMeaning"
        FROM lemmas l
        WHERE NOT l.removed AND l.pos NOT IN (${functionWords})
          AND EXISTS (SELECT 1 FROM word_forms wf JOIN occurrences o ON o.form_id = wf.id WHERE wf.lemma_id = l.id)
        GROUP BY l.language
      `);
      const of = (language: LearningLanguage) => {
        const { total = 0, withoutMeaning = 0 } = rows.find((row) => row.language === language) ?? {};
        return { installed: dictionaryOf(language) !== null, words: { total, withoutMeaning } };
      };
      return { languages: { ja: of("ja"), en: of("en") }, running, error };
    },

    async start() {
      // Von Hand abgelegte JSON-Dateien brauchen zuerst einen Index
      const pending = [
        { name: "JMdict", ...jmdict },
        { name: "JMnedict", ...jmnedict },
      ].filter(({ dbPath, jsonPath }) => !existsSync(dbPath) && existsSync(jsonPath));
      if (pending.length === 0) await openJapanese();
      openEnglish();
      if (options.kanjidic) {
        kanjidic = await openKanjidic(options.kanjidic.dataPath).catch((e: unknown) => {
          console.warn("Could not read the kanji data:", e);
          return null;
        });
      }
      if (pending.length === 0 && !current && !english) {
        console.warn("No dictionary installed. Words have no meanings until an admin downloads it under Server settings > Dictionary.");
        return;
      }
      run(async () => {
        for (const { name, dbPath, jsonPath } of pending) {
          await buildIndexFromFile(dbPath, jsonPath, step(`Preparing ${name}`));
        }
        if (pending.length > 0) await openJapanese();
        for (const language of learningLanguages) await fill(language);
        await prepareKanjidic();
      });
    },

    install,
    installIfMissing(language) {
      if (!dictionaryOf(language)) complete(language);
    },
    complete,
    recheck: (language) => dictionaryOf(language) !== null && run(() => fill(language, true)),

    async idle() {
      // Nach einer Arbeit kann die nächste aus der Warteschlange beginnen
      while (running) await work;
    },
    async close() {
      closed = true;
      queue.clear();
      await closeJapanese();
      await closeEnglish();
    },
  };
}
