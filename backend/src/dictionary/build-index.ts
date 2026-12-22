import { createRequire } from "node:module";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const { setup } = createRequire(import.meta.url)(
  "jmdict-simplified-node/index.js",
) as typeof import("jmdict-simplified-node");

/** Der Teil von jmdict-simplified und jmnedict-simplified, den der Index braucht. */
export interface DictionaryFile {
  version: string;
  dictDate: string;
  tags: unknown;
  dictRevisions: unknown;
  words: { id: string; kanji: { text: string }[]; kana: { text: string }[] }[];
}

const BATCH = 10_000;

/**
 * Baut den LevelDB-Index für jmdict-simplified-node. Das kann auch dessen
 * setup(), legt aber zusätzlich jeden Wortteil ab. Den braucht Watchabulary
 * nicht, und ohne ihn geht es um ein Vielfaches schneller.
 *
 * Gebaut wird in einem Nebenordner, der erst zum Schluss an seinen Platz
 * kommt. Ein abgebrochener Aufbau hinterlässt so nie einen halben Index.
 */
export async function buildIndex(
  dbPath: string,
  file: DictionaryFile,
  onProgress: (percent: number) => void = () => {},
): Promise<void> {
  const building = `${dbPath}.building`;
  const stub = `${building}.json`;
  await rm(building, { recursive: true, force: true });
  await mkdir(dirname(building), { recursive: true });
  // Leeres Wörterbuch, damit setup() Datenbank und Kopfdaten anlegt
  await writeFile(stub, JSON.stringify({ ...file, words: [] }));

  const { db } = (await setup(building, stub)) as unknown as {
    // Die Typen von levelup fehlen im Paket
    db: { batch(operations: { type: "put"; key: string; value: string }[]): Promise<void>; close(): Promise<void> };
  };
  try {
    let batch: { type: "put"; key: string; value: string }[] = [];
    for (const [index, word] of file.words.entries()) {
      batch.push({ type: "put", key: `raw/words/${word.id}`, value: JSON.stringify(word) });
      for (const key of ["kana", "kanji"] as const) {
        for (const { text } of word[key]) batch.push({ type: "put", key: `indexes/${key}/${text}-${word.id}`, value: word.id });
      }
      if (batch.length >= BATCH) {
        await db.batch(batch);
        batch = [];
        onProgress(Math.floor((index / file.words.length) * 100));
      }
    }
    await db.batch(batch);
  } finally {
    await db.close();
    await rm(stub, { force: true });
  }
  await rm(dbPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await moveIntoPlace(building, dbPath);
}

export async function buildIndexFromFile(dbPath: string, jsonPath: string, onProgress?: (percent: number) => void) {
  await buildIndex(dbPath, JSON.parse(await readFile(jsonPath, "utf8")) as DictionaryFile, onProgress);
}

/** Unter Windows hält ein Virenscanner frisch geschriebene Dateien manchmal kurz fest. */
async function moveIntoPlace(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}
