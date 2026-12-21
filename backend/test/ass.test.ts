import { describe, expect, it } from "vitest";

import { cleanAssText, parseAss } from "../src/lib/subtitles/ass.js";
import { detectSubtitleFormat, parseSubtitles } from "../src/lib/subtitles/parse.js";

const ass = `\uFEFF[Script Info]
Title: Test
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize
Style: Default,Arial,20

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Comment: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Kommentar
Dialogue: 0,0:00:05.50,0:00:07.00,Default,,0,0,0,,{\\an8}後で{\\i1}行く{\\i0}よ
Dialogue: 0,0:00:01.00,0:00:03.25,Default,Conan,0,0,0,,真実はいつも\\N一つ！
Dialogue: 1,0:00:01.00,0:00:03.25,Default,Conan,0,0,0,,真実はいつも\\N一つ！
Dialogue: 0,0:00:04.00,0:00:05.00,Sign,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}
Dialogue: 0,0:00:08.00,0:00:09.00,Default,,0,0,0,,あ、そう, 分かった
`;

describe("parseAss", () => {
  it("liest Dialogzeilen sortiert, ohne Tags, Zeichnungen und Doppelte", () => {
    expect(parseAss(ass)).toEqual([
      { number: 1, startTime: 1000, endTime: 3250, text: "真実はいつも\n一つ！" },
      { number: 2, startTime: 5500, endTime: 7000, text: "後で行くよ" },
      { number: 3, startTime: 8000, endTime: 9000, text: "あ、そう, 分かった" },
    ]);
  });

  it("beachtet eine abweichende Format-Zeile", () => {
    const custom = "[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,はい, どうぞ\n";
    expect(parseAss(custom)).toEqual([{ number: 1, startTime: 1000, endTime: 2000, text: "はい, どうぞ" }]);
  });
});

describe("cleanAssText", () => {
  it("wandelt \\N und \\h um", () => {
    expect(cleanAssText("一\\N二\\h三")).toBe("一\n二 三");
  });
});

describe("detectSubtitleFormat", () => {
  it("erkennt ASS, VTT und SRT", () => {
    expect(detectSubtitleFormat(ass)).toBe("ass");
    expect(detectSubtitleFormat("WEBVTT\n\n00:01.000 --> 00:02.000\nあ")).toBe("vtt");
    expect(detectSubtitleFormat("1\n00:00:01,000 --> 00:00:02,000\nあ")).toBe("srt");
    expect(parseSubtitles(ass)).toHaveLength(3);
  });
});
