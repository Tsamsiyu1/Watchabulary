import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { isKanji } from "../kanji/kanji.js";
import { packStrokes, strokesFromSvg, type Strokes } from "../kanji/strokes.js";

/**
 * Baut resources/kanjivg.json.gz neu, aus einem Klon von https://github.com/KanjiVG/kanjivg:
 * npm run build:kanjivg -w backend -- /pfad/zu/kanjivg
 */
const source = process.argv[2];
if (!source) throw new Error("Usage: npm run build:kanjivg -w backend -- <path to a clone of KanjiVG>");
const dir = join(resolve(process.env.INIT_CWD ?? ".", source), "kanji");

const strokes: Strokes = {};
for (const name of readdirSync(dir).sort()) {
  // Dateien mit Zusatz (04e00-Kaisho.svg) sind andere Schreibweisen desselben Zeichens
  const code = /^([0-9a-f]{5})\.svg$/.exec(name)?.[1];
  const character = code && String.fromCodePoint(parseInt(code, 16));
  if (!character || !isKanji(character)) continue;
  const paths = strokesFromSvg(readFileSync(join(dir, name), "utf8"));
  if (paths.length) strokes[character] = paths;
}
const file = resolve(import.meta.dirname, "../../resources/kanjivg.json.gz");
writeFileSync(file, packStrokes(strokes));
console.log(`${Object.keys(strokes).length} kanji written to ${file}`);
