import { describe, expect, it } from "vitest";

import { parseSrt, parseTimestamp } from "../src/lib/subtitles/srt.js";

describe("parseTimestamp", () => {
  it.each([
    ["00:01:02,345", 62_345],
    ["00:01:02.345", 62_345],
    ["01:02.5", 62_500],
    ["1:00:00,000", 3_600_000],
  ])("%s", (input, expected) => {
    expect(parseTimestamp(input)).toBe(expected);
  });
});

describe("parseSrt", () => {
  it("liest normale Blöcke inklusive mehrzeiligem Text", () => {
    const cues = parseSrt("1\r\n00:00:01,000 --> 00:00:02,500\r\nこんにちは\r\n世界\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nはい\r\n");
    expect(cues).toEqual([
      { number: 1, startTime: 1000, endTime: 2500, text: "こんにちは\n世界" },
      { number: 2, startTime: 3000, endTime: 4000, text: "はい" },
    ]);
  });

  it("ignoriert BOM, leere Blöcke und kaputte Zeitangaben", () => {
    const cues = parseSrt(
      "\uFEFF1\n00:00:01,000 --> 00:00:02,000\n\n\n2\n00:00:03,000 --> kaputt\ntext\n\n3\n00:00:05.000 --> 00:00:06.000\nok\n",
    );
    expect(cues).toEqual([{ number: 3, startTime: 5000, endTime: 6000, text: "ok" }]);
  });

  it("liest WebVTT ohne Nummern", () => {
    const cues = parseSrt("WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nあ\n\n00:03.000 --> 00:04.000\nい\n");
    expect(cues.map((c) => [c.number, c.text])).toEqual([
      [1, "あ"],
      [2, "い"],
    ]);
  });
});
