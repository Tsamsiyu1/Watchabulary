import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { JmdictDictionary } from "../src/lib/japanese/dictionary.js";

/** Winzige Datei im jmdict-simplified-Format, um den echten LevelDB-Pfad zu testen. */
const sense = (partOfSpeech: string[], glosses: [string, string][]) => ({
  partOfSpeech,
  appliesToKanji: ["*"],
  appliesToKana: ["*"],
  related: [],
  antonym: [],
  field: [],
  dialect: [],
  misc: [],
  info: [],
  languageSource: [],
  gloss: glosses.map(([lang, text]) => ({ lang, text, gender: null, type: null })),
});

const fixture = {
  version: "test",
  languages: ["eng", "ger"],
  commonOnly: false,
  dictDate: "2026-01-01",
  dictRevisions: [],
  tags: {},
  words: [
    {
      id: "1358280",
      kanji: [{ common: true, text: "食べる", tags: [] }],
      kana: [{ common: true, text: "たべる", tags: [], appliesToKanji: ["*"] }],
      sense: [sense(["v1", "vt"], [["eng", "to eat"], ["ger", "essen"]])],
    },
    {
      // Beginnt ebenfalls mit 食べる, darf bei exakter Suche nicht auftauchen
      id: "1358300",
      kanji: [{ common: true, text: "食べる物", tags: [] }],
      kana: [{ common: false, text: "たべるもの", tags: [], appliesToKanji: ["*"] }],
      sense: [sense(["n"], [["eng", "food"]])],
    },
  ],
};

let dir: string;
let dictionary: JmdictDictionary;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "jmdict-"));
  const jsonPath = join(dir, "jmdict.json");
  writeFileSync(jsonPath, JSON.stringify(fixture));
  dictionary = await JmdictDictionary.open({ dbPath: join(dir, "db"), jsonPath, languages: ["ger", "eng"] });
});

afterAll(async () => {
  await dictionary.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("JmdictDictionary", () => {
  it("findet exakte Treffer über Kanji und Kana", async () => {
    const expected = {
      jmdictId: "1358280",
      meanings: [
        { language: "ger", text: "essen" },
        { language: "eng", text: "to eat" },
      ],
    };
    expect(await dictionary.lookup("食べる", "VERB")).toMatchObject({ ...expected, reading: "たべる" });
    expect(await dictionary.lookup("たべる", "VERB")).toMatchObject({ ...expected, reading: null });
  });

  it("liefert null für unbekannte Wörter", async () => {
    expect(await dictionary.lookup("食べ", "VERB")).toBeNull();
  });
});
