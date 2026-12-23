import type { BookCover } from "./types.js";

const MAX_COVER_BYTES = 8 * 1024 * 1024;

/** Bildformat am Inhalt erkennen. SVG und Unbekanntes gibt es nicht als Titelbild. */
function imageType(data: Uint8Array): string | null {
  const head = Buffer.from(data.subarray(0, 12)).toString("latin1");
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  return null;
}

export function toCover(data: Uint8Array | null | undefined): BookCover | null {
  const contentType = data && data.length <= MAX_COVER_BYTES ? imageType(data) : null;
  return data && contentType ? { contentType, data } : null;
}
