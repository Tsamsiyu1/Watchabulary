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
    ["食べません", "食べる", "polite · negative"],
    ["食べました", "食べる", "polite · past"],
    ["飲まなかった", "飲む", "negative · past"],
    ["書いています", "書く", "progressive / state (〜ている) · polite"],
    ["行ってしまった", "行く", "completed / unintended (〜てしまう) · past"],
    ["見られませんでした", "見る", "potential or passive (〜られる) · polite · negative · past"],
    ["食べさせられた", "食べる", "causative (make / let do) · passive (〜れる / 〜られる) · past"],
    ["行きたくない", "行く", "want to (〜たい) · negative"],
    ["高くなかった", "高い", "negative · past"],
    ["食べれば", "食べる", "conditional (〜ば / 〜たら)"],
    ["食べたら", "食べる", "conditional (〜ば / 〜たら)"],
    ["食べよう", "食べる", "volitional (let's / I'll)"],
    ["調べてみて", "調べる", "try (〜てみる) · te-form"],
    ["待ってください", "待つ", "request (〜てください)"],
    ["怪しまれず", "怪しむ", "passive (〜れる / 〜られる) · negative"],
    ["食べろ", "食べる", "imperative"],
  ])("%s → %s (%s)", (text, baseForm, grammar) => {
    expect(single(text)).toEqual([[text, baseForm, grammar]]);
  });

  it("erkennt te-form und 〜てくれる", () => {
    expect(single("してくれませんか")[0]).toEqual([
      "してくれません",
      "する",
      "for me / us (〜てくれる) · polite · negative",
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

  it("liefert Furigana so, wie die Wörter im Satz stehen", () => {
    const read = (text: string) => tokenizer.furigana(text).map(({ start, end, reading }) => `${text.slice(start, end)}:${reading}`);
    expect(read("昨日、東京で会議が行われた。")).toEqual(["昨日:きのう", "東京:とうきょう", "会議:かいぎ", "行わ:おこなわ"]);
    expect(read("何を\n食べて来なかったの？")).toEqual(["何:なに", "食べ:たべ", "来:こ"]);
    expect(read("私が続きを言う")).toEqual(["私:わたし", "続き:つづき", "言う:いう"]);
    expect(read("聞いて行こう")).toEqual(["聞い:きい", "行こう:いこう"]);
    expect(read("何で")).toEqual(["何:なん"]);
    expect(read("パンはうまい")).toEqual([]);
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
