import Database from "better-sqlite3";
import { createWriteStream, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Englisch-deutsch, aus Wiktionary, CC BY-SA. Zu jeder Datei gibt es nur diese eine Adresse, ohne Prüfsumme. */
export const WIKDICT_URL = "https://download.wikdict.com/dictionaries/sqlite/2/en-de.sqlite3";
const USER_AGENT = "Watchabulary";
const MAX_SIZE = 300_000_000;
/** Darunter ist die Datei unvollständig, es sind über hunderttausend */
const MIN_ENTRIES = 10_000;

/** Lädt das Wörterbuch. Ein vorhandenes bleibt, bis das neue vollständig und geprüft ist. */
export async function downloadWikdict(
  doFetch: typeof fetch,
  path: string,
  { onProgress = () => {}, beforeReplace = async () => {}, minEntries = MIN_ENTRIES }: { onProgress?: (percent: number) => void; beforeReplace?: () => Promise<void>; minEntries?: number } = {},
): Promise<void> {
  let response: Response;
  try {
    response = await doFetch(WIKDICT_URL, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(15 * 60_000) });
  } catch (error) {
    throw new Error(`Could not reach WikDict to download the dictionary (${(error as Error).message})`);
  }
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status})`);

  const size = Number(response.headers.get("content-length")) || null;
  const partial = `${path}.download`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    let received = 0;
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > MAX_SIZE) return done(new Error("The dictionary file is larger than expected"));
        if (size) onProgress(Math.floor((received / size) * 100));
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as never), measure, createWriteStream(partial));
    prepare(partial, minEntries);
    await beforeReplace();
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Prüft die Datei und legt den Index an, mit dem Wörter schnell gefunden werden. */
function prepare(path: string, minEntries: number) {
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(path, { fileMustExist: true });
    const { entries } = sqlite.prepare("SELECT count(*) AS entries FROM simple_translation").get() as { entries: number };
    if (entries < minEntries) throw new Error("incomplete");
    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS watchabulary_translation ON translation (written_rep);
      CREATE INDEX IF NOT EXISTS watchabulary_simple ON simple_translation (written_rep);
    `);
  } catch {
    throw new Error("The downloaded dictionary is damaged. Try again.");
  } finally {
    sqlite?.close();
  }
}
