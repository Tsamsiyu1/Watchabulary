import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { jlptWords, lemmas, mediaUnits, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { startStudy } from "../src/study/studies.js";
import { setProgress } from "../src/users/users.js";
import { getJlptVocabulary } from "../src/vocabulary/jlpt-vocabulary.js";
import { getJlptStats } from "../src/vocabulary/jlpt.js";
import { findScene, listPlaces, setWordsRemoved } from "../src/vocabulary/words.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");
const dictionary: Dictionary = {
  lookup: async (baseForm) => (baseForm === "魚" ? null : { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let second: number;

const add = async (title: string, lines: string[]) =>
  (await importSubtitles(db, tokenizer, dictionary, { content: srt(lines), media: { title, type: "anime" }, unit: { type: "episode", season: 1, number: 1 } })).mediaUnitId;
const lemma = async (base: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get())!.id;
const form = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!.id;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  await add("Eins", ["馬を見た。", "猫と魚を見ました。"]);
  second = await add("Zwei", ["猫を見た。", "猫がいる。"]);
  const level = (word: string, value: number) => ({ jmdictId: word, level: value, kanji: word, kana: word });
  await db.delete(jlptWords).run();
  await db.insert(jlptWords).values([level("猫", 5), level("見る", 5), level("魚", 5), level("鳥", 5), level("馬", 4)]).run();
});

describe("Wortliste einer JLPT-Stufe", () => {
  it("zeigt jedes vorkommende Wort einmal, häufige zuerst, über alle Medien gezählt", async () => {
    for (const mode of ["form", "lemma"] as const) {
      const items = await getJlptVocabulary(db, userId, mode, 5);
      expect(items.map((item) => [item.baseForm, item.occurrenceCount])).toEqual(
        expect.arrayContaining([["猫", 3], ["見る", 3], ["魚", 1]]),
      );
      expect(items).toHaveLength(3);
      expect(items[2]).toMatchObject({ baseForm: "魚", meanings: [], stage: "new" });
      // So viele, wie die Übersicht nennt
      expect((await getJlptStats(db, userId, mode)).find((row) => row.level === 5)!.inMedia).toBe(items.length);
    }
    expect((await getJlptVocabulary(db, userId, "form", 4)).map((item) => item.text)).toEqual(["馬"]);
    expect(await getJlptVocabulary(db, userId, "form", 1)).toEqual([]);
  });

  it("nennt beim Lernen nach Formen die am weitesten gelernte Form und ihren Stand", async () => {
    const see = async () => (await getJlptVocabulary(db, userId, "form", 5)).find((item) => item.baseForm === "見る")!;
    expect(await see()).toMatchObject({ text: "見た", stage: "new", forms: ["見た", "見ました"] });
    expect(await setProgress(db, userId, "form", await form("見ました"), "learning")).toBe("planned");
    expect(await see()).toMatchObject({ id: await form("見ました"), text: "見ました", status: "learning", stage: "planned" });
    expect(await setProgress(db, userId, "form", await form("見た"), "known")).toBe("learned");
    expect(await see()).toMatchObject({ text: "見た", stage: "learned" });
  });

  it("lässt entfernte Wörter weg", async () => {
    await setWordsRemoved(db, [await lemma("猫")], true);
    expect((await getJlptVocabulary(db, userId, "lemma", 5)).map((item) => item.baseForm)).not.toContain("猫");
  });

  it("kennt Beispielszenen und Stellen aus allen Medien, Videos nur aus dem, was der Nutzer lernt", async () => {
    const cat = await lemma("猫");
    expect(await findScene(db, cat)).toBeNull();
    await db.update(mediaUnits).set({ jellyfinItemId: "a".repeat(32) }).where(eq(mediaUnits.id, second)).run();
    // Ohne „+ Study“ gibt es kein Video, nur die Wörterverwaltung (ohne Nutzer) kennt es
    expect((await getJlptVocabulary(db, userId, "lemma", 5)).some((item) => item.hasScene)).toBe(false);
    expect(await findScene(db, cat, { userId })).toBeNull();
    expect((await listPlaces(db, userId, cat)).places.every((place) => place.jellyfinItemId === null)).toBe(true);
    expect((await findScene(db, cat))!.mediaUnitId).toBe(second);

    await startStudy(db, userId, { mediaUnitId: second });
    const scenes = Object.fromEntries((await getJlptVocabulary(db, userId, "lemma", 5)).map((item) => [item.baseForm, item.hasScene]));
    expect(scenes).toEqual({ 猫: true, 見る: true, 魚: false });
    expect((await findScene(db, cat, { userId }))!.mediaUnitId).toBe(second);
    const { total, places } = await listPlaces(db, userId, cat);
    expect(total).toBe(3);
    expect(places.map((place) => place.source)).toEqual(["Zwei · S1E1", "Zwei · S1E1", "Eins · S1E1"]);
  });
});
