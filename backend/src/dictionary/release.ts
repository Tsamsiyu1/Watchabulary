import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

import type { DictionaryFile } from "./build-index.js";

/** Lädt JMdict, JMnedict und KANJIDIC2 aus den Releases von jmdict-simplified auf GitHub. */
const LATEST = "https://api.github.com/repos/scriptin/jmdict-simplified/releases/latest";
const DOWNLOADS = "https://github.com/scriptin/jmdict-simplified/releases/download/";
const USER_AGENT = "Watchabulary";
const MAX_SIZE = 200_000_000;

export interface ReleaseFile {
  url: string;
  size: number;
  /** SHA-256 laut GitHub */
  sha256: string;
}

export interface DictionaryRelease {
  version: string;
  jmdict: ReleaseFile;
  jmnedict: ReleaseFile;
  /** null, wenn das Release keine passende Datei hat. Die Wörterbücher gehen auch ohne. */
  kanjidic: ReleaseFile | null;
}

interface RawRelease {
  tag_name: string;
  assets: { name: string; size: number; digest?: string | null; browser_download_url: string }[];
}

async function get(doFetch: typeof fetch, url: string, timeout: number): Promise<Response> {
  try {
    return await doFetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(timeout) });
  } catch (error) {
    throw new Error(`Could not reach GitHub to download the dictionary (${(error as Error).message})`);
  }
}

export async function latestRelease(doFetch: typeof fetch): Promise<DictionaryRelease> {
  const response = await get(doFetch, LATEST, 20_000);
  if (!response.ok) throw new Error(`GitHub responded with ${response.status}`);
  const release = (await response.json()) as RawRelease;

  const optional = (pattern: RegExp): ReleaseFile | null => {
    const asset = release.assets.find((a) => pattern.test(a.name));
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
    if (!asset || !sha256 || asset.size > MAX_SIZE || !asset.browser_download_url.startsWith(DOWNLOADS)) {
      return null;
    }
    return { url: asset.browser_download_url, size: asset.size, sha256 };
  };
  const find = (pattern: RegExp): ReleaseFile => {
    const file = optional(pattern);
    if (!file) throw new Error("The latest dictionary release has an unexpected format");
    return file;
  };
  return {
    version: release.tag_name,
    jmdict: find(/^jmdict-all-.*\.json\.tgz$/),
    jmnedict: find(/^jmnedict-all-.*\.json\.tgz$/),
    kanjidic: optional(/^kanjidic2-all-.*\.json\.tgz$/),
  };
}

export async function downloadDictionary<File = DictionaryFile>(
  doFetch: typeof fetch,
  file: ReleaseFile,
  onProgress: (percent: number) => void = () => {},
): Promise<File> {
  const response = await get(doFetch, file.url, 15 * 60_000);
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status})`);

  const chunks: Uint8Array[] = [];
  let received = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    received += chunk.length;
    if (received > file.size) break;
    chunks.push(chunk);
    onProgress(Math.floor((received / file.size) * 100));
  }
  const archive = Buffer.concat(chunks);
  if (received !== file.size || createHash("sha256").update(archive).digest("hex") !== file.sha256) {
    throw new Error("The downloaded dictionary is damaged. Try again.");
  }
  return JSON.parse(jsonFromTar(gunzipSync(archive)).toString("utf8")) as File;
}

/** Erste JSON-Datei aus einem TAR-Archiv: 512 Byte Kopf, dann der Inhalt, auf 512 Byte aufgefüllt. */
function jsonFromTar(tar: Buffer): Buffer {
  const text = (start: number, length: number) => tar.toString("latin1", start, start + length).replace(/\0.*$/s, "").trim();
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const name = text(offset, 100);
    if (!name) break;
    const size = parseInt(text(offset + 124, 12), 8);
    if (!Number.isFinite(size)) break;
    const type = text(offset + 156, 1);
    if ((type === "" || type === "0") && name.endsWith(".json")) return tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("The downloaded dictionary contains no data");
}
