import { subtitleContextConfig } from "./context-config.js";

export interface SubtitleEntry {
  id: number;
  mediaUnitId: number;
  /** Millisekunden */
  startTime: number;
  /** Millisekunden */
  endTime: number;
  text: string;
}

/** Untertitel rund um `target` (± Sekunden aus der Konfiguration). */
export function getSubtitleContext<T extends SubtitleEntry>(
  subtitles: T[],
  target: SubtitleEntry,
  options = subtitleContextConfig,
): T[] {
  const from = target.startTime - options.beforeSeconds * 1000;
  const to = target.endTime + options.afterSeconds * 1000;

  return subtitles
    .filter(
      (subtitle) =>
        subtitle.mediaUnitId === target.mediaUnitId &&
        subtitle.startTime <= to &&
        subtitle.endTime >= from,
    )
    .sort((a, b) => a.startTime - b.startTime);
}
