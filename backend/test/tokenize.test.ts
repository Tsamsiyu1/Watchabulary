import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { formatGrammar } from "../src/lib/japanese/grammar.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";

let tokenizer: Tokenizer;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});

afterAll(() => tokenizer.close());

const single = (text: string) => {
  const { units } = tokenizer.tokenize(text);
  return units.map((u) => [u.surface, u.baseForm, formatGrammar(u.grammar)]);
};

describe("Tokenizer: Formen und Grammatik", () => {
  it.each([
    ["食べません", "食べる", "höflich · verneint"],
    ["食べました", "食べる", "höflich · Vergangenheit"],
    ["飲まなかった", "飲む", "verneint · Vergangenheit"],
    ["書いています", "書く", "Verlaufsform (〜ている) · höflich"],
    ["行ってしまった", "行く", "abgeschlossen / ungewollt (〜てしまう) · Vergangenheit"],
    ["見られませんでした", "見る", "Passiv · höflich · verneint · Vergangenheit"],
    ["食べさせられた", "食べる", "Kausativ (veranlassen, lassen) · Passiv · Vergangenheit"],
    ["行きたくない", "行く", "möchte (〜たい) · verneint"],
    ["高くなかった", "高い", "verneint · Vergangenheit"],
    ["食べれば", "食べる", "Konditional (〜ば)"],
    ["食べろ", "食べる", "Imperativ"],
  ])("%s → %s (%s)", (text, baseForm, grammar) => {
    expect(single(text)).toEqual([[text, baseForm, grammar]]);
  });

  it("erkennt te-Form und 〜てくれる", () => {
    expect(single("してくれませんか")[0]).toEqual([
      "してくれません",
      "する",
      "für mich / uns (〜てくれる) · höflich · verneint",
    ]);
  });

  it("liefert Offsets passend zum Originaltext, auch bei ？", () => {
    const { text, units } = tokenizer.tokenize("いいかげんにしてくれませんか？");
    expect(text).toBe("いいかげんにしてくれませんか？");
    for (const unit of units) {
      expect(text.slice(unit.start, unit.end)).toBe(unit.surface);
    }
  });

  it("filtert Zahlen, lateinische Buchstaben und Symbole", () => {
    const surfaces = tokenizer.tokenize("A 10 ！ 猫").units.map((u) => u.surface);
    expect(surfaces).toEqual(["猫"]);
  });
});
