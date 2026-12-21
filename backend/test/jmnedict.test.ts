import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ChainedDictionary,
  JmnedictDictionary,
  type Dictionary,
} from "../src/lib/japanese/dictionary.js";

/** Winzige Datei im jmnedict-simplified-Format. */
const fixture = {
  version: "test",
  languages: ["eng"],
  dictDate: "2026-01-01",
  dictRevisions: [],
  tags: {},
  words: [
    {
      id: "5000001",
      kanji: [{ text: "目暮", tags: [] }],
      kana: [{ text: "めぐれ", tags: [], appliesToKanji: ["*"] }],
      translation: [{ type: ["surname"], related: [], translation: [{ lang: "eng", text: "Megure" }] }],
    },
  ],
};

let dir: string;
let names: JmnedictDictionary;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "jmnedict-"));
  const jsonPath = join(dir, "jmnedict.json");
  writeFileSync(jsonPath, JSON.stringify(fixture));
  names = await JmnedictDictionary.open({ dbPath: join(dir, "db"), jsonPath });
});

afterAll(async () => {
  await names.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("JmnedictDictionary", () => {
  it("liefert Lesung und Namensart", async () => {
    expect(await names.lookup("目暮", "NOUN")).toEqual({
      jmdictId: "name:5000001",
      reading: "めぐれ",
      meanings: [{ language: "eng", text: "Megure (Nachname)" }],
    });
  });

  it("sucht nur bei Nomen", async () => {
    expect(await names.lookup("目暮", "VERB")).toBeNull();
  });
});

describe("ChainedDictionary", () => {
  it("nimmt JMdict zuerst und fällt für Namen auf JMnedict zurück", async () => {
    const words: Dictionary = {
      lookup: async (baseForm) =>
        baseForm === "警部"
          ? { jmdictId: "1", reading: "けいぶ", meanings: [{ language: "eng", text: "police inspector" }] }
          : null,
    };
    const chained = new ChainedDictionary([words, names]);

    expect((await chained.lookup("警部", "NOUN"))?.jmdictId).toBe("1");
    expect((await chained.lookup("目暮", "NOUN"))?.jmdictId).toBe("name:5000001");
    expect(await chained.lookup("存在しない", "NOUN")).toBeNull();
  });
});
