import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Word } from "jmdict-simplified-node";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { lemmaMeanings, lemmas, serverSettings, wordForms } from "../src/db/schema.js";
import { refreshWords } from "../src/dictionary/refresh-words.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { pickEntry, type Dictionary, type DictionaryEntry } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { updateWord } from "../src/vocabulary/words.js";

const entry = (id: string, kanji: string, kana: string, pos: string, text: string) =>
  ({
    id,
    kanji: [{ common: true, text: kanji, tags: [] }],
    kana: [{ common: true, text: kana, tags: [], appliesToKanji: ["*"] }],
    sense: [{ partOfSpeech: [pos], misc: [], gloss: [{ lang: "eng", text }] }],
  }) as unknown as Word;

const shoot = entry("1", "射る", "いる", "v1", "to shoot");
const exist = entry("2", "居る", "いる", "v1", "to be");
const tip = entry("3", "前", "ぜん", "n", "last");
const front = entry("4", "前", "まえ", "n", "in front (of)");

describe("Wahl des Wörterbucheintrags", () => {
  const pick = (words: Word[], ...args: [string, string, object?]) => pickEntry(words, args[0], args[1], ["eng"], args[2])?.jmdictId;

  it("nutzt Schreibung und Lesung aus der Textanalyse", () => {
    expect(pick([shoot, exist], "いる", "VERB")).toBe("1");
    expect(pick([shoot, exist], "いる", "VERB", { dictionaryForm: "居る" })).toBe("2");
    expect(pick([tip, front], "前", "NOUN", { dictionaryForm: "前", reading: "まえ" })).toBe("4");
  });
});

describe("Wörter nacharbeiten", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let unitId: number;

  const words = [shoot, exist];
  /** So wurde bisher nachgeschlagen: immer der erste Treffer */
  const old: Dictionary = { lookup: async (base, pos) => (base === "いる" ? pickEntry(words, base, pos, ["eng"]) : null) };
  const current: Dictionary = {
    lookup: async (base, pos, hint) => (base === "いる" ? pickEntry(words, base, pos, ["eng"], hint) : null),
    entry: async (id, base, pos): Promise<DictionaryEntry | null> => pickEntry(words.filter((w) => w.id === id), base, pos, ["eng"]),
  };
  const iru = () => db.select().from(lemmas).where(eq(lemmas.baseForm, "いる")).get()!;
  const meanings = () => db.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, iru().id)).all().map((m) => m.meaning);

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());
  beforeEach(async () => {
    db = createDb(":memory:");
    runMigrations(db);
    ({ mediaUnitId: unitId } = await importSubtitles(db, tokenizer, old, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n猫がいた。\n",
      media: { title: "Test", type: "movie" },
      unit: { type: "movie" },
    }));
    // Stand eines alten Imports
    db.update(lemmas).set({ dictionaryForm: null }).run();
    db.update(wordForms).set({ grammar: [] }).run();
  });

  it("wählt den richtigen Eintrag und ergänzt die Grammatik, aber nur einmal", async () => {
    expect(meanings()).toEqual(["to shoot"]);
    expect(await refreshWords(db, tokenizer, current)).toBe(1);
    expect(iru()).toMatchObject({ jmdictId: "2", dictionaryForm: "居る" });
    const item = getEpisodeVocabulary(db, unitId, { mode: "form" }).find((i) => i.text === "いた");
    expect(item).toMatchObject({ grammar: "past", meanings: ["was"], baseMeanings: ["to be"] });
    expect(getEpisodeVocabulary(db, unitId, { mode: "lemma" }).find((i) => i.text === "いる")).toMatchObject({ meanings: ["to be"], baseMeanings: [] });

    db.delete(lemmaMeanings).run();
    expect(await refreshWords(db, tokenizer, current)).toBe(0);
    expect(db.select().from(serverSettings).all()).toEqual([{ key: "wordDataVersion", value: 1 }]);
  });

  it("lässt von Hand geänderte Bedeutungen in Ruhe", async () => {
    updateWord(db, iru().id, { reading: null, meanings: ["to be there"] });
    expect(await refreshWords(db, tokenizer, current)).toBe(0);
    expect(meanings()).toEqual(["to be there"]);
  });
});
