import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

/** Liest eine JSON-Datei, gepackt oder von Hand entpackt. Wirft, wenn sie keine ist. */
export async function parseJsonFile(file: Buffer): Promise<{ content: string; data: unknown }> {
  const packed = file[0] === 0x1f && file[1] === 0x8b;
  const content = (packed ? await promisify(gunzip)(file, { maxOutputLength: MAX_UNPACKED_BYTES }) : file).toString("utf8").replace(/^\uFEFF/, "");
  return { content, data: JSON.parse(content) };
}
