import type { Word } from "jmdict-simplified-node";
import { describe, expect, it } from "vitest";

import { matchesWordClass, pickEntry } from "../src/lib/japanese/dictionary.js";

const word = (id: string, kanji: string[], kana: string[], senses: [string[], [string, string][]][]): Word => ({
  id,
  kanji: kanji.map((text) => ({ text, common: true, tags: [] })),
  kana: kana.map((text) => ({ text, common: true, tags: [], appliesToKanji: ["*"] })),
  sense: senses.map(([partOfSpeech, glosses]) => ({
    partOfSpeech,
    appliesToKanji: ["*"],
    appliesToKana: ["*"],
    field: [],
    dialect: [],
    misc: [],
    info: [],
    gloss: glosses.map(([lang, text]) => ({ lang, text, type: null })),
  })),
});

describe("matchesWordClass", () => {
  it.each(["v1", "v5k", "v5u", "v5m", "v5t", "v5n", "v5b", "v5g", "v5k-s", "vk", "vs", "vs-i", "vz"])(
    "VERB passt auf %s",
    (pos) => expect(matchesWordClass(pos, "VERB")).toBe(true),
  );

  it("trennt Adjektive und Determinative", () => {
    expect(matchesWordClass("adj-i", "ADJ")).toBe(true);
    expect(matchesWordClass("adj-na", "ADJ")).toBe(true);
    expect(matchesWordClass("adj-pn", "ADJ")).toBe(false);
    expect(matchesWordClass("adj-pn", "DET")).toBe(true);
  });
});

describe("pickEntry", () => {
  it("wählt den Eintrag mit passender Wortart und liefert Lesung und Bedeutungen", () => {
    const entry = pickEntry(
      [
        word("1", ["書く"], ["かく"], [[["n"], [["eng", "noun sense"]]]]),
        word("2", ["書く"], ["かく"], [
          [["v5k", "vt"], [["eng", "to write"], ["ger", "schreiben"]]],
        ]),
      ],
      "書く",
      "VERB",
      ["ger", "eng"],
    );

    expect(entry).toEqual({
      jmdictId: "2",
      reading: "かく",
      meanings: [
        { language: "ger", text: "schreiben" },
        { language: "eng", text: "to write" },
      ],
      pos: "VERB",
    });
  });

  it("nimmt bei reinen Kana-Wörtern keine Lesung", () => {
    const entry = pickEntry([word("3", [], ["する"], [[["vs-i"], [["eng", "to do"]]]])], "する", "VERB", ["eng"]);
    expect(entry?.reading).toBeNull();
  });
});
