import { parseTimestamp, type SubtitleCue } from "./srt.js";

/**
 * Liest ASS/SSA-Untertitel (Advanced SubStation Alpha), das übliche
 * Format für Anime-Untertitel in MKV-Dateien.
 *
 * - Nur `Dialogue:`-Zeilen aus `[Events]`, Feldreihenfolge laut `Format:`
 * - Override-Tags (`{\an8\pos(…)}`) werden entfernt, `\N` wird zum Zeilenumbruch
 * - Zeichnungen (`{\p1}…`) werden verworfen
 * - Doppelte Zeilen (gleiche Zeit, gleicher Text, z. B. für Schatten-Effekte)
 *   werden zusammengefasst, das Ergebnis ist nach Startzeit sortiert
 */
export function parseAss(input: string): SubtitleCue[] {
  const lines = input.replace(/^\uFEFF/, "").split(/\r\n?|\n/);

  let section = "";
  let format: string[] = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
  const cues: Omit<SubtitleCue, "number">[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const sectionMatch = line.match(/^\s*\[(.+)\]\s*$/);
    if (sectionMatch) {
      section = sectionMatch[1].toLowerCase();
      continue;
    }

    if (section !== "events") continue;

    const [, key, value] = line.match(/^\s*([A-Za-z]+)\s*:\s*(.*)$/) ?? [];
    if (!key) continue;

    if (key.toLowerCase() === "format") {
      format = value.split(",").map((f) => f.trim().toLowerCase());
      continue;
    }

    if (key.toLowerCase() !== "dialogue") continue;

    // Der Text ist das letzte Feld und darf selbst Kommas enthalten.
    const parts = value.split(",");
    const fields = parts.slice(0, format.length - 1);
    fields.push(parts.slice(format.length - 1).join(","));
    const get = (name: string) => fields[format.indexOf(name)]?.trim() ?? "";

    let startTime: number;
    let endTime: number;
    try {
      startTime = parseTimestamp(get("start"));
      endTime = parseTimestamp(get("end"));
    } catch {
      continue;
    }

    const text = cleanAssText(fields[format.indexOf("text")] ?? "");
    if (!text) continue;

    const key2 = `${startTime}|${endTime}|${text}`;
    if (seen.has(key2)) continue;
    seen.add(key2);

    cues.push({ startTime, endTime, text });
  }

  return cues
    .sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime)
    .map((cue, index) => ({ number: index + 1, ...cue }));
}

/** Entfernt ASS-Formatierung aus einem Dialogtext. */
export function cleanAssText(raw: string): string {
  let text = "";
  let drawing = false;

  // Text in Blöcke aus Override-Tags und normalem Text zerlegen
  for (const part of raw.split(/(\{[^}]*\})/)) {
    if (part.startsWith("{") && part.endsWith("}")) {
      const mode = part.match(/\\p(\d+)/);
      if (mode) drawing = mode[1] !== "0";
      continue;
    }
    if (!drawing) text += part;
  }

  return text
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}
