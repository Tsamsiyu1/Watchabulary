export interface SubtitleCue {
  number: number;
  /** Millisekunden */
  startTime: number;
  /** Millisekunden */
  endTime: number;
  text: string;
}

const TIMESTAMP = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/;

/** Wandelt `00:01:02,345`, `00:01:02.345` oder `01:02.345` in Millisekunden um. */
export function parseTimestamp(value: string): number {
  const match = value.trim().match(TIMESTAMP);

  if (!match) {
    throw new Error(`Ungültiger Zeitstempel: ${value}`);
  }

  const [, hours = "0", minutes, seconds, fraction = "0"] = match;

  return (
    Number(hours) * 3_600_000 +
    Number(minutes) * 60_000 +
    Number(seconds) * 1000 +
    Number(fraction.padEnd(3, "0"))
  );
}

/**
 * Liest SRT- und WebVTT-Untertitel.
 *
 * Bewusst tolerant: fehlende Nummern, Punkt statt Komma im Zeitstempel,
 * BOM, Windows-Zeilenenden und leere Blöcke führen nicht zum Abbruch.
 * Blöcke ohne gültige Zeitangabe oder ohne Text werden übersprungen.
 */
export function parseSrt(input: string): SubtitleCue[] {
  const normalized = input
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");

  const cues: SubtitleCue[] = [];
  const blocks = normalized.split(/\n[ \t]*\n/);

  for (const block of blocks) {
    const lines = block.split("\n");
    const timingIndex = lines.findIndex((line) => line.includes("-->"));

    if (timingIndex === -1) {
      continue; // z. B. "WEBVTT"-Kopf, NOTE-Blöcke oder Müll
    }

    const timing = lines[timingIndex].match(/^\s*(\S+)\s*-->\s*(\S+)/);
    if (!timing) continue;

    let startTime: number;
    let endTime: number;
    try {
      startTime = parseTimestamp(timing[1]);
      endTime = parseTimestamp(timing[2]);
    } catch {
      continue;
    }

    const text = lines
      .slice(timingIndex + 1)
      .join("\n")
      .trim();

    if (!text) continue;

    const numberLine = lines[timingIndex - 1]?.trim();
    const parsedNumber = numberLine ? Number(numberLine) : NaN;
    const previous = cues[cues.length - 1]?.number ?? 0;
    const number =
      Number.isInteger(parsedNumber) && parsedNumber > previous
        ? parsedNumber
        : previous + 1;

    cues.push({ number, startTime, endTime, text });
  }

  return cues;
}
