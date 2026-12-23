import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { NativeLanguage } from "../languages.js";

/** Der Teil von kanjidic2-all aus jmdict-simplified, den die Kanji-Ansicht braucht */
export interface KanjidicFile {
  characters: {
    literal: string;
    misc: { grade: number | null; strokeCounts: number[]; frequency: number | null };
    readingMeaning: { groups: { readings: { type: string; value: string }[]; meanings: { lang: string; value: string }[] }[] } | null;
  }[];
}

export interface KanjidicEntry {
  /** Lesungen wie in KANJIDIC2: der Punkt trennt die Okurigana ab (た.べる), ein Strich steht bei Vor- und Nachsilben */
  on: string[];
  kun: string[];
  /** Je Sprachcode mit zwei Buchstaben. Deutsch hat KANJIDIC2 bisher nicht. */
  meanings: Partial<Record<NativeLanguage, string[]>>;
  strokeCount: number | null;
  /** 1 bis 6 Grundschule, 8 übrige Jōyō-Kanji, 9 und 10 Kanji für Namen */
  grade: number | null;
  /** Rang unter den 2500 häufigsten Kanji in Zeitungen */
  frequency: number | null;
}

export type Kanjidic = ReadonlyMap<string, KanjidicEntry>;

/** Darunter ist die Datei unvollständig, es sind gut 13.000 */
export const MIN_KANJI = 2_000;

function toEntry({ misc, readingMeaning }: KanjidicFile["characters"][number]): KanjidicEntry {
  const groups = readingMeaning?.groups ?? [];
  const readings = (type: string) => groups.flatMap((group) => group.readings.filter((r) => r.type === type).map((r) => r.value));
  const meanings = (language: NativeLanguage) => groups.flatMap((group) => group.meanings.filter((m) => m.lang === language).map((m) => m.value));
  return {
    on: readings("ja_on"),
    kun: readings("ja_kun"),
    meanings: { de: meanings("de"), en: meanings("en") },
    strokeCount: misc.strokeCounts[0] ?? null,
    grade: misc.grade,
    frequency: misc.frequency,
  };
}

/** Speichert nur, was die Kanji-Ansicht braucht. Eine vorhandene Datei bleibt, bis die neue vollständig ist. */
export async function saveKanjidic(path: string, file: KanjidicFile, minKanji = MIN_KANJI): Promise<void> {
  if (!Array.isArray(file.characters) || file.characters.length < minKanji) throw new Error("The downloaded kanji dictionary is incomplete");
  const entries = file.characters.map((character) => [character.literal, toEntry(character)] as const);
  const building = `${path}.building`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(building, JSON.stringify(entries));
    await rename(building, path);
  } finally {
    await rm(building, { force: true });
  }
}

export async function openKanjidic(path: string): Promise<Kanjidic | null> {
  return existsSync(path) ? new Map(JSON.parse(await readFile(path, "utf8")) as [string, KanjidicEntry][]) : null;
}
