import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WikdictDictionary } from "../src/lib/english/dictionary.js";
import { splitEnglishSentences } from "../src/lib/english/sentences.js";
import { EnglishTokenizer } from "../src/lib/english/tokenize.js";
import { cleanSubtitleText } from "../src/lib/subtitles/clean.js";
import { decodeSubtitleFile } from "../src/lib/subtitles/decode.js";
import { isWrittenIn } from "../src/lib/text-language.js";
import { wikdictFile } from "./helpers/wikdict.js";

let tokenizer: EnglishTokenizer;
beforeAll(async () => {
  tokenizer = await EnglishTokenizer.create();
});

/** "surface=Grundform/Wortart" je Wort, ohne Funktionswörter */
const words = (text: string) =>
  tokenizer
    .tokenize(text)
    .units.filter((unit) => unit.pos !== "FUNCTION")
    .map((unit) => `${unit.surface}=${unit.baseForm}/${unit.pos}`);

describe("Englische Textanalyse", () => {
  it("findet Grundform und Wortart", () => {
    expect(words("She gave him three books.")).toEqual(["gave=give/VERB", "three=three/NUM", "books=book/NOUN"]);
    expect(words("The children were running quickly.")).toEqual(["children=child/NOUN", "running=run/VERB", "quickly=quickly/ADV"]);
  });

  it("nennt die Grammatik der Form", () => {
    const grammar = (text: string, surface: string) => tokenizer.tokenize(text).units.find((unit) => unit.surface === surface)?.grammar;
    expect(grammar("She gave him a book.", "gave")).toEqual(["simplePast"]);
    expect(grammar("I like dogs.", "dogs")).toEqual(["plural"]);
    expect(grammar("I am running.", "running")).toEqual(["ingForm"]);
    expect(grammar("I like dogs.", "like")).toEqual([]);
  });

  it("gibt Stellen im unveränderten Text an, auch bei Kurzformen und Umbrüchen", () => {
    const text = "I don't know,\nyou're the “best” dancer!";
    const { units } = tokenizer.tokenize(text);
    for (const unit of units) expect(text.slice(unit.start, unit.end).toLowerCase()).toBe(unit.surface.toLowerCase());
    expect(units.map((unit) => unit.baseForm)).toEqual(expect.arrayContaining(["know", "dancer"]));
  });

  it("hält kleine Wörter für Funktionswörter und lässt Namen weg", () => {
    const { units } = tokenizer.tokenize("The man is not in London with Jessica.");
    expect(units.filter((unit) => unit.pos === "FUNCTION").map((unit) => unit.baseForm)).toEqual(expect.arrayContaining(["the", "be", "not"]));
    expect(words("The man is not in London with Jessica.")).toEqual(["man=man/NOUN"]);
  });
});

describe("Englischer Text", () => {
  it("trennt Sätze, aber nicht nach Abkürzungen", () => {
    expect(splitEnglishSentences("Mr. Smith left. Did he? Yes!")).toEqual(["Mr. Smith left.", "Did he?", "Yes!"]);
  });

  it("entfernt Geräusche und Sprecher aus Untertiteln", () => {
    expect(cleanSubtitleText("[door slams]\nJOHN: Who is there?", "en").text).toBe("Who is there?");
    expect(cleanSubtitleText("♪ (music) ♪", "en").text).toBe("");
  });

  it("unterscheidet Englisch von anderen Sprachen mit derselben Schrift", () => {
    const german = "Ich weiß nicht, was du von mir willst. Er hat das Haus gestern Abend verlassen und ist nicht zurückgekommen. Wo warst du denn die ganze Zeit?";
    const english = "I don't know what you want from me. He left the house last night and did not come back. Where have you been all this time?";
    expect(isWrittenIn("en", [english])).toBe(true);
    expect(isWrittenIn("en", [german])).toBe(false);
    expect(isWrittenIn("en", ["犬が走る"])).toBe(false);
    expect(isWrittenIn("ja", [english])).toBe(false);
  });

  it("liest ältere englische Dateien", () => {
    expect(decodeSubtitleFile(Uint8Array.from([0x63, 0x61, 0x66, 0xe9]), "en")).toBe("café");
  });
});

describe("WikDict", () => {
  const dir = mkdtempSync(join(tmpdir(), "wikdict-"));
  let dictionary: WikdictDictionary;
  beforeAll(() => {
    wikdictFile(join(dir, "en-de.sqlite3"));
    dictionary = WikdictDictionary.open(join(dir, "en-de.sqlite3"));
  });
  afterAll(async () => {
    await dictionary.close();
    rmSync(dir, { recursive: true });
  });
  const meanings = async (word: string, pos: string) => (await dictionary.lookup(word, pos))?.meanings.map((m) => `${m.language}:${m.text}`);

  it("wählt die Übersetzungen der Wortart, jede nur einmal", async () => {
    expect(await meanings("run", "VERB")).toEqual(["ger:laufen", "ger:rennen", "ger:betreiben"]);
    expect(await meanings("run", "NOUN")).toEqual(["ger:Lauf"]);
  });

  it("nimmt die gebräuchlichste zuerst und findet britische Schreibungen unter der amerikanischen", async () => {
    expect(await meanings("color", "NOUN")).toEqual(["ger:Farbe", "ger:Tinktur"]);
    expect(await meanings("colour", "NOUN")).toEqual(["ger:Farbe", "ger:Tinktur"]);
  });

  it("nimmt sonst irgendeine Wortart und andere Schreibung", async () => {
    expect(await meanings("dog", "VERB")).toEqual(["ger:Hund"]);
    // "Adverb" ist kein Verb
    expect(await meanings("quickly", "ADV")).toEqual(["ger:schnell"]);
    expect(await meanings("german", "NOUN")).toEqual(["ger:Deutsch"]);
    expect(await dictionary.lookup("xyzzy", "NOUN")).toBeNull();
  });
});
