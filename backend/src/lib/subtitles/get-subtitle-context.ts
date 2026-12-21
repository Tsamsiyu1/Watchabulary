import { subtitleContextConfig } from "./context-config";

export interface SubtitleEntry {
  id: number;
  episodeId: number;
  sequence: number;
  startMs: number;
  endMs: number;
  text: string;
}

export function getSubtitleContext(
  subtitles: SubtitleEntry[],
  target: SubtitleEntry,
): SubtitleEntry[] {
  const startMs =
    target.startMs -
    subtitleContextConfig.beforeSeconds * 1000;

  const endMs =
    target.endMs +
    subtitleContextConfig.afterSeconds * 1000;

  return subtitles
    .filter(
      (subtitle) =>
        subtitle.episodeId === target.episodeId &&
        subtitle.startMs <= endMs &&
        subtitle.endMs >= startMs,
    )
    .sort((a, b) => a.startMs - b.startMs);
}