import { describe, expect, it } from "vitest";

import type { NewWord } from "../src/api/client";
import { planRound, repeatStep, taskOf, upcomingScene, type RoundStep } from "../src/round";

const gap = { kind: "gap", options: [], answer: -1 };
const word = (progressId: number, options = 4) =>
  ({
    card: { progressId, examples: [] },
    tasks: [...(options ? [{ kind: "meaning", options: Array.from({ length: options }, (_, i) => ({ text: `${progressId}-${i}`, reading: null })), answer: 1 }] : []), gap],
  }) as unknown as NewWord;
const names = (steps: RoundStep[]) => steps.map(({ kind, word: { card } }) => `${card.progressId} ${kind}`);

describe("Runde mit neuen Wörtern", () => {
  it("zeigt erst alle Wörter, lässt dann die Bedeutungen wählen und zuletzt tippen, nie zweimal hintereinander dasselbe", () => {
    expect(names(planRound([word(1), word(2), word(3)]))).toEqual([
      "1 intro", "2 intro", "3 intro",
      "1 meaning", "2 meaning", "3 meaning",
      "1 gap", "2 gap", "3 gap",
    ]);
    for (const count of [2, 3]) {
      const steps = planRound(Array.from({ length: count }, (_, i) => word(i)));
      expect(steps).toHaveLength(count * 3);
      for (let i = 0; i < count; i++) expect(steps.filter((step) => step.word.card.progressId === i).map(({ kind }) => kind)).toEqual(["intro", "meaning", "gap"]);
      expect(steps.some((step, index) => step.word === steps[index + 1]?.word)).toBe(false);
    }
  });

  it("lässt die Auswahl weg, wenn es keine falschen Antworten gibt", () => {
    expect(names(planRound([word(1, 0)]))).toEqual(["1 intro", "1 gap"]);
  });

  it("wiederholt einen Fehler etwas später, aber vor der nächsten Aufgabe zum selben Wort", () => {
    const [, , , first, ...rest] = planRound([word(1), word(2), word(3)]);
    expect(names([first])).toEqual(["1 meaning"]);
    const steps = names(repeatStep(first, rest));
    expect(steps.indexOf("1 meaning")).toBe(2);
    expect(steps.indexOf("1 meaning")).toBeLessThan(steps.indexOf("1 gap"));

    const [, choose, type] = planRound([word(1)]);
    expect(names(repeatStep(choose, [type]))).toEqual(["1 meaning", "1 gap"]);
    expect(names(repeatStep(type, []))).toEqual(["1 gap"]);
  });

  it("mischt die Antworten, ohne die richtige zu verlieren", () => {
    for (let i = 0; i < 20; i++) {
      const task = taskOf({ kind: "meaning", word: word(1) })!;
      expect(task.options).toHaveLength(4);
      expect(task.options[task.answer].text).toBe("1-1");
    }
    expect(taskOf({ kind: "intro", word: word(1) })).toBeNull();
  });

  it("lädt die Szene voraus, die als nächste zu hören ist", () => {
    const step = (kind: RoundStep["kind"], subtitleId: number, jellyfinItemId: string | null = "video") =>
      ({ kind, card: { examples: [{ subtitleId, jellyfinItemId, source: "Test" }] } }) as unknown as Parameters<typeof upcomingScene>[0][number];
    expect(upcomingScene([step("gap", 1), step("listenSentence", 2), step("intro", 3)])?.subtitleId).toBe(2);
    expect(upcomingScene([step("meaning", 1), step("intro", 3)])?.subtitleId).toBe(3);
    expect(upcomingScene([step("intro", 1, null)])).toBeNull();
    expect(upcomingScene([step("word", 1)])).toBeNull();
  });
});
