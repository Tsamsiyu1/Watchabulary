import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Word } from "jmdict-simplified-node";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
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
  const iru = async () => (await db.select().from(lemmas).where(eq(lemmas.baseForm, "いる")).get())!;
  const meanings = async () => (await db.select().from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, (await iru()).id)).all()).map((m) => m.meaning);

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());
  beforeEach(async () => {
    db = await createTestDb();
    ({ mediaUnitId: unitId } = await importSubtitles(db, tokenizer, old, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n猫がいた。\n",
      media: { title: "Test", type: "movie" },
      unit: { type: "movie" },
    }));
    // Stand eines alten Imports
    await db.update(lemmas).set({ dictionaryForm: null }).run();
    await db.update(wordForms).set({ grammar: [] }).run();
  });

  it("wählt den richtigen Eintrag und ergänzt die Grammatik, aber nur einmal", async () => {
    expect(await meanings()).toEqual(["to shoot"]);
    expect(await refreshWords(db, tokenizer, current)).toBe(1);
    expect(await iru()).toMatchObject({ jmdictId: "2", dictionaryForm: "居る" });
    const item = (await getEpisodeVocabulary(db, unitId, { mode: "form" })).find((i) => i.text === "いた");
    expect(item).toMatchObject({ grammar: "past", meanings: ["was"], baseMeanings: ["to be"] });
    expect((await getEpisodeVocabulary(db, unitId, { mode: "lemma" })).find((i) => i.text === "いる")).toMatchObject({ meanings: ["to be"], baseMeanings: [] });

    await db.delete(lemmaMeanings).run();
    expect(await refreshWords(db, tokenizer, current)).toBe(0);
    expect(await db.select().from(serverSettings).all()).toEqual([{ key: "wordDataVersion", value: 1 }]);
  });

  it("lässt von Hand geänderte Bedeutungen in Ruhe", async () => {
    await updateWord(db, (await iru()).id, { reading: null, meanings: ["to be there"] }, "en");
    expect(await refreshWords(db, tokenizer, current)).toBe(0);
    expect(await meanings()).toEqual(["to be there"]);
  });

  it("läuft mit force noch einmal, lässt von Hand Berichtigtes aber stehen", async () => {
    await refreshWords(db, tokenizer, old);
    expect(await refreshWords(db, tokenizer, current)).toBe(0);
    // Ein Admin hat 猫 zu ネコ berichtigt, samt Lesung und Schreibung
    await db.update(lemmas).set({ baseForm: "ネコ", reading: "von Hand", dictionaryForm: "ネコ" }).where(eq(lemmas.baseForm, "猫")).run();
    expect(await refreshWords(db, tokenizer, current, () => {}, { force: true })).toBe(1);
    expect(await meanings()).toEqual(["to be"]);
    expect(await db.select().from(lemmas).where(eq(lemmas.baseForm, "ネコ")).get()).toMatchObject({ reading: "von Hand", dictionaryForm: "ネコ" });
  });
});
