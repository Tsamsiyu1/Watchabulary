import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { learningProgress, lemmas, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { setProgress } from "../src/users/users.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { getJlptStats, jlptLevelsFor } from "../src/vocabulary/jlpt.js";
import { getKnownWords } from "../src/vocabulary/progress.js";
import { answerCard, ratings } from "../src/review/review.js";

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let unitId: number;

/** Wörterbuch-Attrappe: 犯人 mit echter JMdict-ID, sonst nichts (→ Zuordnung über die Schreibweise). */
const dictionary: Dictionary = {
  async lookup(baseForm) {
    if (baseForm === "犯人") return { jmdictId: "1481630", reading: "はんにん", meanings: [] };
    // ID, die nicht auf der Liste steht (z. B. andere JMdict-Fassung) → Schreibung + Lesung
    if (baseForm === "窓") return { jmdictId: "99999999", reading: "まど", meanings: [] };
    return null;
  },
};

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = (await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all());
  unitId = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n犯人は窓から猫を見ました。\n",
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    })
  ).mediaUnitId;
});

const lemma = async (base: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get())!.id;

describe("JLPT", () => {
  it("lädt die Liste und ordnet über JMdict-ID oder Schreibweise zu", async () => {
    const levels = await jlptLevelsFor(db, [await lemma("犯人"), await lemma("窓"), await lemma("猫"), await lemma("見る")]);
    expect(levels.get(await lemma("犯人"))).toBe(3);
    expect(levels.get(await lemma("窓"))).toBe(5);
    expect(levels.get(await lemma("見る"))).toBe(5);

    // gleiche Schreibung, andere Lesung, ID nicht auf der Liste → keine Zuordnung
    const [{ id: other }] = await db
      .insert(lemmas)
      .values({ baseForm: "上手", pos: "NOUN", reading: "かみて", jmdictId: "99999998" })
      .returning({ id: lemmas.id })
      .all();
    expect((await jlptLevelsFor(db, [other])).get(other) ?? null).toBeNull();

    const items = await getEpisodeVocabulary(db, unitId, { mode: "lemma", userId });
    expect(items.find((i) => i.text === "犯人")?.jlpt).toBe(3);
  });

  it("zählt je Stufe, was vorkommt und was gelernt ist", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    await setProgress(db, userId, "lemma", await lemma("窓"), "learning");
    const stats = await getJlptStats(db, userId, "lemma");
    const n5 = stats.find((s) => s.level === 5)!;
    expect(n5.listTotal).toBeGreaterThan(600);
    expect(n5).toMatchObject({ inMedia: 3, learned: 1, learning: 0, planned: 1 });
    expect(stats.find((s) => s.level === 3)).toMatchObject({ inMedia: 1, learned: 0 });
    expect(stats.map((s) => s.level)).toEqual([5, 4, 3, 2, 1]);
  });

  it("zählt im Formen-Modus eine Grundform als gelernt, wenn eine Form gelernt ist", async () => {
    const form = (await db.select().from(wordForms).where(eq(wordForms.lemmaId, await lemma("見る"))).get())!;
    await setProgress(db, userId, "form", form.id, "known");
    expect((await getJlptStats(db, userId, "form")).find((s) => s.level === 5)!.learned).toBe(1);
    expect((await getJlptStats(db, userId, "lemma")).find((s) => s.level === 5)!.learned).toBe(0);
  });

  it("zählt, wie viele Wörter man insgesamt kennt", async () => {
    // Zwei Formen von 見る zählen als ein Wort
    const lemmaId = await lemma("見る");
    await db.insert(wordForms).values({ lemmaId, surface: "見ない", grammar: [] }).run();
    for (const { id } of await db.select().from(wordForms).where(eq(wordForms.lemmaId, lemmaId)).all()) {
      await setProgress(db, userId, "form", id, "known");
    }
    // Aufgenommen, aber noch nie geübt, zählt noch nicht als angefangen
    const cat = (await db.select().from(wordForms).where(eq(wordForms.lemmaId, await lemma("猫"))).get())!;
    await setProgress(db, userId, "form", cat.id, "learning");
    expect(await getKnownWords(db, userId, "form")).toEqual({ known: 1, started: 0 });

    const card = (await db.select().from(learningProgress).where(eq(learningProgress.formId, cat.id)).get())!;
    await answerCard(db, userId, card.id, ratings.again);
    expect(await getKnownWords(db, userId, "form")).toEqual({ known: 1, started: 1 });
    // Mehrmals gewusst, bis die nächste Abfrage erst in Monaten ansteht
    let at = new Date();
    for (let i = 0; i < 6; i++) at = new Date((await answerCard(db, userId, card.id, ratings.easy, at)).dueAt);
    expect(await getKnownWords(db, userId, "form")).toEqual({ known: 2, started: 0 });
    expect(await getKnownWords(db, userId, "lemma")).toEqual({ known: 0, started: 0 });
  });
});
