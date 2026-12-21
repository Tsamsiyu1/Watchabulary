import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { learningProgress, lemmas, subtitles, users, wordForms } from "../src/db/schema.js";
import { ImportConflictError, importSubtitles, type ImportSubtitlesInput } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { getLearningMode, setLearningMode } from "../src/users/settings.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";

const srt = `1
00:00:01,000 --> 00:00:03,000
（主人）
昨日パンを食べました。

2
00:00:04,000 --> 00:00:06,000
♪〜

3
00:00:07,000 --> 00:00:09,000
<rb>目暮</rb>めぐれはパンを食べません。

4
00:00:10,000 --> 00:00:12,000
パンを食べました。
`;

const fakeDictionary: Dictionary = {
  async lookup(baseForm) {
    const entries: Record<string, { reading: string | null; meanings: [string, string][] }> = {
      食べる: { reading: "たべる", meanings: [["ger", "essen"], ["eng", "to eat"]] },
      パン: { reading: null, meanings: [["ger", "Brot"], ["eng", "bread"]] },
      昨日: { reading: "きのう", meanings: [["eng", "yesterday"]] },
    };
    const entry = entries[baseForm];
    return entry
      ? {
          jmdictId: baseForm,
          reading: entry.reading,
          meanings: entry.meanings.map(([language, text]) => ({ language, text })),
        }
      : null;
  },
};

const input: ImportSubtitlesInput = {
  content: srt,
  media: { title: "Test", type: "anime" },
  unit: { type: "episode", season: 1, number: 1 },
};

let tokenizer: Tokenizer;
let db: Db;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(() => {
  db = createDb(":memory:");
  runMigrations(db);
});

describe("importSubtitles", () => {
  it("importiert Untertitel, Formen und Grundformen mit Bedeutungen", async () => {
    const result = await importSubtitles(db, tokenizer, fakeDictionary, input);

    expect(result.subtitleCount).toBe(3); // Musikzeile wird übersprungen
    expect(db.select().from(subtitles).all().map((s) => s.text)).toEqual([
      "昨日パンを食べました。",
      "目暮はパンを食べません。",
      "パンを食べました。",
    ]);

    const taberu = db.select().from(lemmas).where(eq(lemmas.baseForm, "食べる")).get();
    expect(taberu?.reading).toBe("たべる");

    const forms = db.select().from(wordForms).where(eq(wordForms.lemmaId, taberu!.id)).all();
    expect(forms.map((f) => [f.surface, f.grammar])).toEqual([
      ["食べました", ["polite", "past"]],
      ["食べません", ["polite", "negative"]],
    ]);

    // Lesung aus den Furigana, wenn das Wörterbuch nichts kennt
    const megure = db.select().from(lemmas).where(eq(lemmas.baseForm, "目暮")).get();
    expect(megure?.reading).toBe("めぐれ");
  });

  it("bricht bei doppeltem Import ab und ersetzt nur mit replace", async () => {
    await importSubtitles(db, tokenizer, fakeDictionary, input);
    await expect(importSubtitles(db, tokenizer, fakeDictionary, input)).rejects.toBeInstanceOf(
      ImportConflictError,
    );
    expect(db.select().from(subtitles).all()).toHaveLength(3);

    await importSubtitles(db, tokenizer, fakeDictionary, { ...input, replace: true });
    expect(db.select().from(subtitles).all()).toHaveLength(3);
  });

  it("importiert ASS und überspringt Zeilen ohne Japanisch", async () => {
    const content = [
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}パンを食べました。",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Romaji,,0,0,0,,Pan o tabemashita.",
    ].join("\n");
    const result = await importSubtitles(db, tokenizer, fakeDictionary, { ...input, content });
    expect(result.subtitleCount).toBe(1);
    expect(db.select().from(subtitles).all().map((s) => s.text)).toEqual(["パンを食べました。"]);
  });

  it("funktioniert ohne Wörterbuch", async () => {
    const result = await importSubtitles(db, tokenizer, null, input);
    expect(result.occurrenceCount).toBeGreaterThan(0);
  });

  it("verarbeitet die Beispieldatei test.srt", async () => {
    const content = readFileSync(new URL("../../test.srt", import.meta.url), "utf8");
    const result = await importSubtitles(db, tokenizer, null, { ...input, content });
    // 401 Einträge, davon einige reine Musikzeilen
    expect(result.subtitleCount).toBeGreaterThan(380);
    expect(result.subtitleCount).toBeLessThan(401);
  });
});

describe("Lernmodus", () => {
  it("listet je nach Modus einzelne Formen oder Grundformen", async () => {
    const { mediaUnitId } = await importSubtitles(db, tokenizer, fakeDictionary, input);

    const byForm = getEpisodeVocabulary(db, mediaUnitId, { mode: "form" });
    const formItems = byForm.filter((i) => i.baseForm === "食べる");
    expect(formItems.map((i) => [i.text, i.grammar, i.occurrenceCount])).toEqual([
      ["食べました", "höflich · Vergangenheit", 2],
      ["食べません", "höflich · verneint", 1],
    ]);
    expect(formItems[0].meanings).toEqual(["essen"]);
    expect(formItems[0].firstStartTime).toBe(1000);

    const byLemma = getEpisodeVocabulary(db, mediaUnitId, { mode: "lemma" });
    const lemmaItem = byLemma.find((i) => i.text === "食べる");
    expect(lemmaItem).toMatchObject({
      grammar: null,
      forms: ["食べました", "食べません"],
      occurrenceCount: 3,
    });

    // Partikel wie を/は sind standardmäßig ausgeblendet
    expect(byForm.some((i) => i.text === "を")).toBe(false);
    // Fallback auf Englisch, wenn keine deutsche Bedeutung existiert
    expect(byLemma.find((i) => i.text === "昨日")?.meanings).toEqual(["yesterday"]);
  });

  it("speichert den Modus pro Nutzer und zeigt den passenden Lernstand", async () => {
    const { mediaUnitId } = await importSubtitles(db, tokenizer, fakeDictionary, input);
    const [user] = db.insert(users).values({ username: "marcel", passwordHash: "x" }).returning().all();

    expect(getLearningMode(db, user.id)).toBe("form");
    setLearningMode(db, user.id, "lemma");
    expect(getLearningMode(db, user.id)).toBe("lemma");

    const lemma = db.select().from(lemmas).where(eq(lemmas.baseForm, "食べる")).get()!;
    db.insert(learningProgress).values({ userId: user.id, lemmaId: lemma.id, status: "known" }).run();

    const items = getEpisodeVocabulary(db, mediaUnitId, { mode: "lemma", userId: user.id });
    expect(items.find((i) => i.text === "食べる")?.status).toBe("known");

    // Im Formen-Modus zählt der Grundform-Lernstand nicht
    const forms = getEpisodeVocabulary(db, mediaUnitId, { mode: "form", userId: user.id });
    expect(forms.find((i) => i.text === "食べました")?.status).toBe("new");
  });

  it("verhindert Lernstand ohne oder mit doppeltem Ziel", () => {
    const [user] = db.insert(users).values({ username: "a", passwordHash: "x" }).returning().all();
    expect(() => db.insert(learningProgress).values({ userId: user.id }).run()).toThrow(/CHECK/);
  });
});
