import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { parseJsonFile } from "../lib/json-file.js";
import { BACKUP_FORMAT, BACKUP_VERSION, backupSchema, type Backup } from "./format.js";

/** Größte Datei, die sich hochladen lässt. Eine Bewertung braucht entpackt rund 500 Byte. */
export const MAX_BACKUP_BYTES = 30 * 1024 * 1024;

/** Die Datei ist kein lesbares Backup. */
export class BackupError extends Error {}

export const packBackup = async (backup: Backup): Promise<Buffer> => await promisify(gzip)(JSON.stringify(backup));

/** Liest eine Backup-Datei, gepackt oder von Hand entpackt. */
export async function unpackBackup(file: Buffer): Promise<Backup> {
  let content: string;
  let data: unknown;
  try {
    ({ content, data } = await parseJsonFile(file));
  } catch {
    throw new BackupError("This file is not a Watchabulary backup");
  }

  const { format, version } = (data ?? {}) as { format?: unknown; version?: unknown };
  if (format !== BACKUP_FORMAT) throw new BackupError("This file is not a Watchabulary backup");
  if (typeof version === "number" && version > BACKUP_VERSION) {
    throw new BackupError("This backup was made with a newer version of Watchabulary. Update the server first.");
  }
  const parsed = backupSchema.safeParse(data);
  // Nullzeichen kann Postgres nicht speichern
  if (!parsed.success || content.includes("\\u0000")) throw new BackupError("This backup is damaged and cannot be restored");
  return parsed.data;
}
