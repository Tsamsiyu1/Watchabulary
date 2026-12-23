import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

/** Striche je Kanji aus KanjiVG, siehe resources/README.md */
const STROKES_FILE = fileURLToPath(new URL("../../resources/kanjivg.json.gz", import.meta.url));

/** Kantenlänge des Quadrats, in dem die Striche liegen */
export const STROKE_BOX = 109;

export type Strokes = Record<string, string[]>;

let loading: Promise<Strokes> | undefined;

/** Striche eines Kanji in Schreibreihenfolge als SVG-Pfade, null wenn KanjiVG es nicht kennt. Die Datei wird erst beim ersten Kanji gelesen. */
export async function strokesOf(character: string): Promise<string[] | null> {
  loading ??= readFile(STROKES_FILE).then((data) => JSON.parse(gunzipSync(data).toString("utf8")) as Strokes);
  const strokes = await loading;
  return Object.hasOwn(strokes, character) ? strokes[character] : null;
}

/** Pfade aus einer SVG-Datei von KanjiVG. Sie stehen dort in Schreibreihenfolge. */
export const strokesFromSvg = (svg: string): string[] => [...svg.matchAll(/<path\b[^>]*\sd="([^"]+)"/g)].map((match) => match[1]);

export const packStrokes = (strokes: Strokes): Buffer => gzipSync(JSON.stringify(strokes), { level: 9 });
