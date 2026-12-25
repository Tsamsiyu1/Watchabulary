import { describe, expect, it } from "vitest";

import { fitsMeaning, groupByMeaning } from "../src/translation/meaning-fit.js";

describe("Passt die Bedeutung zur Übersetzung im Satz?", () => {
  it.each([
    ["slept", "to sleep; to lie idle"],
    ["is running", "to run"],
    ["The cats", "cat (esp. the domestic cat)"],
    ["went", "to go"],
    ["gave up", "to give up"],
    ["good morning", "Good morning!"],
    ["parties", "party"],
  ])("englisch: %s passt zu %s", (translation, meaning) => expect(fitsMeaning(translation, meaning, "en")).toBe(true));

  it.each([
    ["wheelbarrow", "cat"],
    ["give up", "to give"],
    ["gave", "to give up"],
    ["house", "one of the many cards in a house of cards"],
    ["", "cat"],
    ["…", "cat"],
  ])("englisch: %s passt nicht zu %s", (translation, meaning) => expect(fitsMeaning(translation, meaning, "en")).toBe(false));

  it.each([
    ["schläft", "schlafen"],
    ["geschlafen", "schlafen"],
    ["die Hunde", "Hund"],
    ["Häuser", "Haus; Gebäude"],
    ["ging", "gehen"],
    ["aß", "essen"],
    ["schöne", "schön"],
    ["war", "sein"],
  ])("deutsch: %s passt zu %s", (translation, meaning) => expect(fitsMeaning(translation, meaning, "de")).toBe(true));

  it.each([
    ["Schubkarre", "Katze"],
    ["steht … auf", "stehen"],
    ["Leiter", "Leben"],
  ])("deutsch: %s passt nicht zu %s", (translation, meaning) => expect(fitsMeaning(translation, meaning, "de")).toBe(false));

  it("wählt für Sätze, auf die mehrere Bedeutungen passen, die gemeinsame", () => {
    const items = [{ word: "bridge" }, { word: "bridge, deck" }, { word: "deck" }, { word: "chopsticks" }, { word: "a chopstick" }];
    expect(groupByMeaning(items, ["bridge", "deck; bridge"], "en").map(({ meaning, inDictionary, items }) => [meaning, inDictionary, items.length])).toEqual([
      ["deck; bridge", true, 3],
      ["chopsticks", false, 2],
    ]);
  });
});
