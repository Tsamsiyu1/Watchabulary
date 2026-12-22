/**
 * Untertiteldatei als Text lesen. Japanische Dateien aus dem Netz sind nicht
 * immer UTF-8, sondern auch UTF-16 (mit BOM) oder Shift_JIS.
 */
export function decodeSubtitleFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}
