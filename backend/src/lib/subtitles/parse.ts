import { parseAss } from "./ass.js";
import { parseSrt, type SubtitleCue } from "./srt.js";

export type SubtitleFormat = "srt" | "vtt" | "ass";

/** Erkennt das Format am Inhalt (Dateiendungen sind bei Jellyfin-Downloads nicht verlässlich). */
export function detectSubtitleFormat(content: string): SubtitleFormat {
  const head = content.replace(/^\uFEFF/, "").slice(0, 2000);
  if (/^\s*\[(Script Info|V4\+? Styles|Events)\]/im.test(head)) return "ass";
  if (/^\s*WEBVTT/.test(head)) return "vtt";
  return "srt";
}

/** Liest SRT, WebVTT oder ASS/SSA. */
export function parseSubtitles(content: string, format = detectSubtitleFormat(content)): SubtitleCue[] {
  return format === "ass" ? parseAss(content) : parseSrt(content);
}
