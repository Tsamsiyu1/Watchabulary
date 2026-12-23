/**
 * Importiert eine Untertiteldatei (SRT, WebVTT oder ASS/SSA, wird erkannt).
 *
 *   npm run import:srt -w backend -- <datei> --title "Detektiv Conan" --episode 1 [--season 1]
 *     [--type anime] [--unit-type episode] [--unit-title "..."] [--replace] [--no-dictionary]
 *     [--language ja]
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { config } from "../config.js";
import { getDb, runMigrations } from "../db/index.js";
import { ImportConflictError, importSubtitles, WrongLanguageError } from "../import/import-subtitles.js";
import {
  ChainedDictionary,
  JmdictDictionary,
  JmnedictDictionary,
  type Dictionary,
} from "../lib/japanese/dictionary.js";
import { learningLanguages, toLearningLanguage } from "../languages.js";
import { WikdictDictionary } from "../lib/english/dictionary.js";
import { EnglishTokenizer } from "../lib/english/tokenize.js";
import { decodeSubtitleFile } from "../lib/subtitles/decode.js";
import { Tokenizer } from "../lib/japanese/tokenize.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    language: { type: "string", default: "ja" },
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
  console.error('Usage: import-srt <file> --title "<title>" [--season N] [--episode N] [--replace] [--language ja|en]');
  process.exit(1);
}

const language = toLearningLanguage(values.language);
if (!language) {
  console.error(`--language must be one of ${learningLanguages.join(", ")}`);
  process.exit(1);
}

const toNumber = (value: string | undefined) => (value === undefined ? null : Number(value));

const db = getDb();
await runMigrations(db);

const japanese = language === "ja" ? await Tokenizer.create() : null;
const tokenizer = japanese ?? (await EnglishTokenizer.create());
const opened: { close(): Promise<void> }[] = [];
const dictionary = values["no-dictionary"] ? null : await openDictionary();

async function openDictionary(): Promise<Dictionary> {
  if (language === "en") {
    if (!existsSync(config.wikdictPath)) {
      console.error("No English dictionary found. The app downloads it as soon as someone learns English, or import without meanings using --no-dictionary.");
      process.exit(1);
    }
    const wikdict = WikdictDictionary.open(config.wikdictPath);
    opened.push(wikdict);
    return wikdict;
  }
  try {
    const jmdict = await JmdictDictionary.open({
      ...config.jmdict,
      languages: config.meaningLanguages,
      verbose: true,
    });
    opened.push(jmdict);

    // JMnedict ist optional: nur nutzen, wenn Datei oder Index vorhanden sind.
    if (!existsSync(config.jmnedict.jsonPath) && !existsSync(config.jmnedict.dbPath)) {
      console.log(`No JMnedict found (${config.jmnedict.jsonPath}), names will have no dictionary reading.`);
      return jmdict;
    }

    const jmnedict = await JmnedictDictionary.open({ ...config.jmnedict, verbose: true });
    opened.push(jmnedict);
    return new ChainedDictionary([jmdict, jmnedict]);
  } catch (error) {
    console.error(
      `JMdict could not be opened (${(error as Error).message}).\n` +
        `Put the JSON file at ${config.jmdict.jsonPath} (or set JMDICT_JSON_PATH) ` +
        `or import without meanings using --no-dictionary.`,
    );
    japanese?.close();
    process.exit(1);
  }
}

try {
  const result = await importSubtitles(db, tokenizer, dictionary, {
    content: decodeSubtitleFile(await readFile(file), language),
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
    `Done: ${result.subtitleCount} subtitles, ${result.occurrenceCount} occurrences, ` +
      `${result.formCount} forms, ${result.newLemmaCount} new base forms.`,
  );
} catch (error) {
  if (error instanceof ImportConflictError || error instanceof WrongLanguageError) {
    console.error(error.message);
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  japanese?.close();
  for (const d of opened) await d.close();
  await db.close();
}
