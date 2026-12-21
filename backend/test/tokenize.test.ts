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
    ["書いています", "書く", "Verlaufsform / Zustand (〜ている) · höflich"],
    ["行ってしまった", "行く", "abgeschlossen / ungewollt (〜てしまう) · Vergangenheit"],
    ["見られませんでした", "見る", "Passiv / Potential (〜れる / 〜られる) · höflich · verneint · Vergangenheit"],
    ["食べさせられた", "食べる", "Kausativ (veranlassen, lassen) · Passiv / Potential (〜れる / 〜られる) · Vergangenheit"],
    ["行きたくない", "行く", "möchte (〜たい) · verneint"],
    ["高くなかった", "高い", "verneint · Vergangenheit"],
    ["食べれば", "食べる", "Konditional (〜ば / 〜たら)"],
    ["食べたら", "食べる", "Konditional (〜ば / 〜たら)"],
    ["食べよう", "食べる", "Volitional (lass uns / wohl)"],
    ["調べてみて", "調べる", "ausprobieren (〜てみる) · te-Form"],
    ["待ってください", "待つ", "Bitte (〜てください)"],
    ["怪しまれず", "怪しむ", "Passiv / Potential (〜れる / 〜られる) · verneint"],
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

  it("liefert Lesungen und erkennt Namen", () => {
    const units = tokenizer.tokenize("目暮警部はパンを食べません。").units;
    expect(units.map((u) => [u.surface, u.baseForm, u.reading])).toEqual([
      ["目暮", "目暮", "めぐれ"],
      ["警部", "警部", "けいぶ"],
      ["は", "は", null],
      ["パン", "パン", null],
      ["を", "を", null],
      ["食べません", "食べる", "たべる"],
    ]);
  });

  it("behandelt である als Kopula, nicht als 〜てある", () => {
    const unit = tokenizer.tokenize("犯行である").units.find((u) => u.baseForm === "だ");
    expect(unit?.grammar).not.toContain("progressive");
  });

  it("verbindet お/ご und 様 mit dem Nomen", () => {
    const units = tokenizer.tokenize("お客様").units;
    expect(units.map((u) => [u.surface, u.baseForm, u.reading])).toEqual([["お客様", "お客様", "おきゃくさま"]]);
  });

  it("liefert Offsets passend zum Originaltext, auch bei ？ und Emoji", () => {
    const { text, units } = tokenizer.tokenize("😀いいかげんにしてくれませんか？");
    for (const unit of units) {
      expect(text.slice(unit.start, unit.end)).toBe(unit.surface);
    }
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
