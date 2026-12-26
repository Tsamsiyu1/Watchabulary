import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pastParticiple, pastTense, presentParticiple } from "../src/lib/english/conjugate.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { formMeanings, nativeFormMeanings } from "../src/vocabulary/form-meaning.js";

let tokenizer: Tokenizer;
beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

const translate = (text: string, ...meanings: string[]) => {
  const [unit] = tokenizer.tokenize(text).units;
  expect(unit.surface).toBe(text);
  return formMeanings(unit, meanings);
};

describe("Bedeutung einer Form", () => {
  it.each([
    ["してくれません", "to do", "won't do (for me)"],
    ["食べる", "to eat", "to eat"],
    ["食べました", "to eat", "ate"],
    ["食べます", "to eat", "eat / will eat"],
    ["食べない", "to eat", "don't eat"],
    ["食べなかった", "to eat", "didn't eat"],
    ["食べている", "to eat", "is eating"],
    ["してた", "to do", "was doing"],
    ["死んだ", "to die", "died"],
    ["死んでいる", "to die", "has died"],
    ["知っている", "to know", "know"],
    ["殺された", "to kill", "was killed"],
    ["食べられない", "to eat", "can't eat / isn't eaten"],
    ["食べさせられた", "to eat", "was made to eat"],
    ["帰らせてくれ", "to go home", "please let (me) go home"],
    ["してもらえませんでした", "to do", "couldn't have (someone) do"],
    ["行きたくなかった", "to go", "didn't want to go"],
    ["待ってください", "to wait", "please wait"],
    ["出さないでください", "to take out", "please don't take out"],
    ["待ってろ", "to wait", "keep waiting!"],
    ["構うな", "to mind", "don't mind!"],
    ["行ってみよう", "to go", "let's try going / I'll try going"],
    ["食べたら", "to eat", "if … eat"],
    ["食べて", "to eat", "eat and …"],
    ["言ったじゃない", "to say", "said, right?"],
    ["言っただろう", "to say", "probably said"],
    ["なっちゃった", "to become", "ended up becoming"],
    ["書いてある", "to write", "has been written"],
    ["書けない", "to be able to write", "can't write"],
    ["来た", "to come (spatially or temporally)", "came (spatially or temporally)"],
    ["よかった", "good", "was good"],
    ["寒くない", "cold", "isn't cold"],
    ["なかった", "nonexistent", "wasn't there"],
    ["簡単に", "simple", "simply"],
    ["有名な", "famous", "famous"],
    ["でした", "be", "was"],
  ])("%s: %s → %s", (form, base, expected) => {
    expect(translate(form, base)[0]).toBe(expected);
  });

  const german = (text: string, ...meanings: string[]) => {
    // Mit これ davor wie im Satz, allein liest UniDic でない anders
    const unit = tokenizer.tokenize(`これ${text}`).units.at(-1)!;
    expect(unit.surface).toBe(text);
    return nativeFormMeanings(unit, meanings.map((meaning) => ({ language: "ger", meaning })), "de");
  };

  it.each([
    ["じゃない", ["ist nicht", "sind nicht"]],
    ["じゃねえ", ["ist nicht", "sind nicht"]],
    ["でない", ["ist nicht", "sind nicht"]],
    ["じゃなかった", ["war nicht", "waren nicht"]],
    ["じゃなくて", ["ist nicht und …", "sind nicht und …"]],
    ["だった", ["war", "waren"]],
    ["でした", ["war", "waren"]],
    ["でしょう", ["ist wohl", "sind wohl"]],
    ["だったら", ["wenn … ist", "wenn … sind"]],
    ["だ", ["sein (Kopula)", "ist", "sind"]],
    ["です", ["sein (Kopula)", "ist", "sind"]],
  ])("%s auf Deutsch → %j", (form, expected) => {
    expect(german(form, "sein (Kopula)", "ist", "sind")).toEqual(expected);
  });

  it("lässt andere deutsche Bedeutungen stehen", () => {
    expect(german("じゃない", "eigene Bedeutung")).toEqual(["eigene Bedeutung"]);
    expect(german("食べない", "essen")).toEqual(["essen"]);
  });

  it("nimmt ohne deutsche Bedeutung die englische", () => {
    const [unit] = tokenizer.tokenize("じゃない").units;
    expect(nativeFormMeanings(unit, [{ language: "eng", meaning: "be" }], "de")).toEqual(["isn't"]);
  });

  it("lässt stehen, was sich nicht beugen lässt", () => {
    // Eigene Bedeutung des Admins, kein Verb im Infinitiv
    expect(translate("食べた", "had a meal")).toEqual(["had a meal"]);
    expect(translate("食べた", "to eat", "see also")).toEqual(["ate"]);
    expect(translate("食べた")).toEqual([]);
  });

  it("beugt englische Verben", () => {
    expect(["stop", "carry", "make", "die", "prefer", "open", "see", "be"].map(presentParticiple)).toEqual([
      "stopping", "carrying", "making", "dying", "preferring", "opening", "seeing", "being",
    ]);
    expect(["stop", "carry", "make", "play", "fix", "panic", "quit"].map(pastTense)).toEqual(["stopped", "carried", "made", "played", "fixed", "panicked", "quit"]);
    expect(["write", "admit", "wait"].map(pastParticiple)).toEqual(["written", "admitted", "waited"]);
  });
});
