import { beforeEach, describe, expect, it, vi } from "vitest";

import { browserLanguage, fill, formatNumber, formatPercent, grammarText, serverText, setUiLanguage, sourceText, t, uiLanguage } from "../src/i18n";
import german from "../src/i18n/de";
import { serverMessages, sourceFiles } from "./messages";

const placeholders = (text: string) => [...new Set(text.match(/\{\w+\}/g))].sort();

beforeEach(() => {
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
  return setUiLanguage("en");
});

describe("Texte der Oberfläche", () => {
  it("zeigt ohne Übersetzung den englischen Text aus dem Code", () => {
    expect(t("Review##state")).toBe("Review");
    expect(t("Delete {name}?", { name: "Conan" })).toBe("Delete Conan?");
    expect(t("{n} word|{n} words", { n: 1 })).toBe("1 word");
    expect(t("{n} word|{n} words", { n: 1200 })).toBe("1,200 words");
  });

  it("übersetzt nach dem Umschalten und stellt auch Zahlen um", async () => {
    await setUiLanguage("de");
    expect(document.documentElement.lang).toBe("de");
    expect(t("Review")).toBe("Wiederholen");
    expect(t("Review##state")).toBe("Wiederholung");
    expect(t("{n} word|{n} words", { n: 1 })).toBe("1 Wort");
    expect(t("{n} word|{n} words", { n: 1200 })).toBe("1.200 Wörter");
    expect(formatNumber(1.5)).toBe("1,5");
    expect(formatPercent(50)).toMatch(/^50\s%$/);
    await setUiLanguage("en");
    expect(t("Review")).toBe("Review");
  });

  it("lässt die zuletzt gewählte Sprache gewinnen", async () => {
    const slow = setUiLanguage("de");
    await setUiLanguage("en");
    await slow;
    expect(uiLanguage.value).toBe("en");
  });

  it("setzt Platzhalter in Werten nicht noch einmal ein", () => {
    expect(fill("{a} {b}", { a: "{b}", b: "x" })).toBe("{b} x");
    expect(fill("{a} {missing}", { a: "x" })).toBe("x {missing}");
  });

  it.each([
    [["de-AT", "en"], "de"],
    [["fr", "de"], "de"],
    [["en-US", "de"], "en"],
    [["fr"], "en"],
  ])("nimmt vor der Anmeldung die Sprache des Browsers: %j", (languages, expected) => {
    vi.stubGlobal("navigator", { languages });
    expect(browserLanguage()).toBe(expected);
  });
});

describe("Deutsche Texte", () => {
  it("haben dieselben Platzhalter und Formen wie das Original", () => {
    const wrong = Object.entries(german.texts).filter(([key, text]) => {
      const [from, to] = [key.split("|"), text.split("|")];
      return from.length !== to.length || from.some((form, i) => String(placeholders(form)) !== String(placeholders(to[i])));
    });
    expect(wrong).toEqual([]);
    // Beim Server darf die Übersetzung etwas weglassen, etwa eine interne Nummer
    expect(Object.entries(german.server).filter(([key, text]) => placeholders(text).some((name) => !key.includes(name)))).toEqual([]);
  });

  it("werden alle noch gebraucht", () => {
    const code = sourceFiles("frontend/src").filter(({ path }) => !path.includes("/i18n/")).map(({ text }) => text.replaceAll("\\'", "'")).join("\n");
    expect(Object.keys(german.texts).filter((key) => !['"', "'", "`"].some((quote) => code.includes(quote + key + quote)))).toEqual([]);
  });
});

describe("Meldungen des Servers", () => {
  it("sind alle übersetzt", async () => {
    const messages = serverMessages();
    // Findet die Suche plötzlich kaum noch etwas, stimmt sie nicht mehr
    expect(messages.length).toBeGreaterThan(180);
    await setUiLanguage("de");
    expect(messages.filter((message) => serverText(message) === message)).toEqual([]);
  });

  it("werden auch mit eingesetzten Werten erkannt", async () => {
    await setUiLanguage("de");
    expect(serverText("No Japanese text subtitles")).toBe("Keine Textuntertitel auf Japanisch");
    expect(serverText("Jellyfin is unreachable: Jellyfin responded with 503")).toBe("Jellyfin ist nicht erreichbar: Jellyfin hat mit 503 geantwortet");
    expect(serverText('"犬" is not in the dictionary')).toBe("„犬“ steht nicht im Wörterbuch");
    expect(serverText("Something new")).toBe("Something new");
  });

  it("bleiben auf Englisch, wie sie sind", () => {
    expect(serverText("No Japanese text subtitles")).toBe("No Japanese text subtitles");
  });

  it("übersetzt Grammatik und Fundstellen", async () => {
    await setUiLanguage("de");
    expect(grammarText("polite · past")).toBe("höflich · Vergangenheit");
    expect(sourceText("Detektiv Conan · Episode 3")).toBe("Detektiv Conan · Folge 3");
    expect(sourceText("Past · English")).toBe("Past · English");
  });
});
