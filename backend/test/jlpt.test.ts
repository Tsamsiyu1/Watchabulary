import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { lemmas, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { setProgress } from "../src/users/users.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { getJlptStats, jlptLevelsFor } from "../src/vocabulary/jlpt.js";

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
  db = createDb(":memory:");
  runMigrations(db);
  [{ id: userId }] = db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  unitId = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n犯人は窓から猫を見ました。\n",
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    })
  ).mediaUnitId;
});

const lemma = (base: string) => db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get()!.id;

describe("JLPT", () => {
  it("lädt die Liste und ordnet über JMdict-ID oder Schreibweise zu", () => {
    const levels = jlptLevelsFor(db, [lemma("犯人"), lemma("窓"), lemma("猫"), lemma("見る")]);
    expect(levels.get(lemma("犯人"))).toBe(3);
    expect(levels.get(lemma("窓"))).toBe(5);
    expect(levels.get(lemma("見る"))).toBe(5);

    // gleiche Schreibung, andere Lesung, ID nicht auf der Liste → keine Zuordnung
    const [{ id: other }] = db
      .insert(lemmas)
      .values({ baseForm: "上手", pos: "NOUN", reading: "かみて", jmdictId: "99999998" })
      .returning({ id: lemmas.id })
      .all();
    expect(jlptLevelsFor(db, [other]).get(other) ?? null).toBeNull();

    const items = getEpisodeVocabulary(db, unitId, { mode: "lemma", userId });
    expect(items.find((i) => i.text === "犯人")?.jlpt).toBe(3);
  });

  it("zählt je Stufe, was vorkommt und was gelernt ist", () => {
    setProgress(db, userId, "lemma", lemma("猫"), "known");
    setProgress(db, userId, "lemma", lemma("窓"), "learning");
    const stats = getJlptStats(db, userId, "lemma");
    const n5 = stats.find((s) => s.level === 5)!;
    expect(n5.listTotal).toBeGreaterThan(600);
    expect(n5).toMatchObject({ inMedia: 3, learned: 1, learning: 1 });
    expect(stats.find((s) => s.level === 3)).toMatchObject({ inMedia: 1, learned: 0 });
    expect(stats.map((s) => s.level)).toEqual([5, 4, 3, 2, 1]);
  });

  it("zählt im Formen-Modus eine Grundform als gelernt, wenn eine Form gelernt ist", () => {
    const form = db.select().from(wordForms).where(eq(wordForms.lemmaId, lemma("見る"))).get()!;
    setProgress(db, userId, "form", form.id, "known");
    expect(getJlptStats(db, userId, "form").find((s) => s.level === 5)!.learned).toBe(1);
    expect(getJlptStats(db, userId, "lemma").find((s) => s.level === 5)!.learned).toBe(0);
  });
});
