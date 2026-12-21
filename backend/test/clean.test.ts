import { describe, expect, it } from "vitest";

import { cleanSubtitleText } from "../src/lib/subtitles/clean.js";

describe("cleanSubtitleText", () => {
  it("entfernt Furigana und merkt sich die Lesung", () => {
    expect(cleanSubtitleText("<rb>八菱</rb>やつびし銀行の<rb>山崎</rb>やまざき頭取が")).toEqual({
      text: "八菱銀行の山崎頭取が",
      furigana: [
        { base: "八菱", reading: "やつびし" },
        { base: "山崎", reading: "やまざき" },
      ],
    });
  });

  it("entfernt Sprecher-Angaben, auch mit Furigana darin", () => {
    expect(cleanSubtitleText("（目暮<rb>十三</rb>じゅうぞう）まあまあ ご主人").text).toBe("まあまあ ご主人");
    expect(cleanSubtitleText("（主人）\nいいかげんにしてくれませんか？").text).toBe(
      "いいかげんにしてくれませんか？",
    );
  });

  it("verwirft Musikzeilen und Tags", () => {
    expect(cleanSubtitleText("♪〜").text).toBe("");
    expect(cleanSubtitleText("{\\an8}<i>はい</i>").text).toBe("はい");
  });
});

describe("cleanSubtitleText: Grenzen der Lesung", () => {
  it("beendet die Lesung vor Katakana und Kanji", () => {
    expect(cleanSubtitleText("（<rb>江戸川</rb>えどがわコナン）コナン").text).toBe("コナン");
    expect(cleanSubtitleText("<rb>江戸川</rb>えどがわコナン").furigana).toEqual([
      { base: "江戸川", reading: "えどがわ" },
    ]);
  });

  it("gibt ein angehängtes は/を an den Text zurück", () => {
    expect(cleanSubtitleText("<rb>目暮</rb>めぐれはパンを食べた")).toEqual({
      text: "目暮はパンを食べた",
      furigana: [{ base: "目暮", reading: "めぐれ" }],
    });
  });
});
