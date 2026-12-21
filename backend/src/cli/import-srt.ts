/**
 * Importiert eine SRT/VTT-Datei.
 *
 *   npm run import:srt -w backend -- <datei> --title "Detektiv Conan" --episode 1 [--season 1]
 *     [--type anime] [--unit-type episode] [--unit-title "..."] [--replace] [--no-dictionary]
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";
import { ImportConflictError, importSubtitles } from "../import/import-subtitles.js";
import { JmdictDictionary } from "../lib/japanese/dictionary.js";
import { Tokenizer } from "../lib/japanese/tokenize.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    title: { type: "string" },
    type: { type: "string", default: "anime" },
    season: { type: "string" },
    episode: { type: "string" },
    "unit-type": { type: "string" },
    "unit-title": { type: "string" },
    replace: { type: "boolean", default: false },
    "no-dictionary": { type: "boolean", default: false },
  },
});

const [file] = positionals;
if (!file || !values.title) {
  console.error('Aufruf: import-srt <datei> --title "<Titel>" [--season N] [--episode N] [--replace]');
  process.exit(1);
}

const toNumber = (value: string | undefined) => (value === undefined ? null : Number(value));

const db = getDb();
runMigrations(db);

const tokenizer = await Tokenizer.create();
const dictionary = values["no-dictionary"] ? null : await openDictionary();

async function openDictionary() {
  try {
    return await JmdictDictionary.open({ ...config.jmdict, languages: config.meaningLanguages, verbose: true });
  } catch (error) {
    console.error(
      `JMdict konnte nicht geöffnet werden (${(error as Error).message}).\n` +
        `Lege die JSON-Datei unter ${config.jmdict.jsonPath} ab (oder setze JMDICT_JSON_PATH) ` +
        `oder importiere ohne Bedeutungen mit --no-dictionary.`,
    );
    tokenizer.close();
    process.exit(1);
  }
}

try {
  const result = await importSubtitles(db, tokenizer, dictionary, {
    content: await readFile(file, "utf8"),
    media: { title: values.title, type: values.type! },
    unit: {
      type: values["unit-type"] ?? (values.episode ? "episode" : "movie"),
      season: toNumber(values.season),
      number: toNumber(values.episode),
      title: values["unit-title"] ?? null,
    },
    replace: values.replace,
  });

  console.log(
    `Fertig: ${result.subtitleCount} Untertitel, ${result.occurrenceCount} Vorkommen, ` +
      `${result.formCount} Formen, ${result.newLemmaCount} neue Grundformen.`,
  );
} catch (error) {
  if (error instanceof ImportConflictError) {
    console.error(error.message);
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  tokenizer.close();
  await dictionary?.close();
}
