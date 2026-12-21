import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSrt } from "./srt.js";

const projectRoot = resolve(
  fileURLToPath(new URL("../../", import.meta.url)),
);

const srtPath = resolve(projectRoot, "test.srt");

const srt = await readFile(srtPath, "utf8");

const subtitles = parseSrt(srt);

console.log(`Gefundene Untertitel: ${subtitles.length}`);

for (const subtitle of subtitles.slice(0, 10)) {
  console.log(subtitle);
}