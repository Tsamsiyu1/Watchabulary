import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { ankiNotes } from "../src/anki/export.js";
import { learningProgress, lemmas, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { describeCards } from "../src/review/review.js";
import { startStudy } from "../src/study/studies.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { setProgress } from "../src/users/users.js";
import { createTestDb } from "./helpers/db.js";

const dictionary: Dictionary = {
  lookup: async (baseForm) => ({
    jmdictId: baseForm,
    reading: null,
    meanings: (baseForm === "だ" ? ["sein (Kopula)", "ist", "sind"] : [`${baseForm} (de)`]).map((text) => ({ language: "ger", text })),
  }),
};

let tokenizer: Tokenizer;
beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

it("zeigt zu じゃない auf Deutsch „ist nicht“, auf der Karte, in der Wortliste und in Anki", async () => {
  const db = await createTestDb();
  const [{ id: userId }] = await db.insert(users).values({ username: "anna", nativeLanguage: "de", learningLanguage: "ja" }).returning().all();
  const { mediaId, mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
    content: "1\n00:00:01,000 --> 00:00:02,000\n野武士である\n\n2\n00:00:03,000 --> 00:00:04,000\nこれじゃない\n",
    media: { title: "Test", type: "anime" },
    unit: { type: "episode", season: 1, number: 1 },
  });
  await startStudy(db, userId, { mediaId });

  const form = (await db
    .select({ id: wordForms.id })
    .from(wordForms)
    .innerJoin(lemmas, eq(wordForms.lemmaId, lemmas.id))
    .where(and(eq(lemmas.baseForm, "だ"), eq(wordForms.surface, "じゃない")))
    .get())!;
  await setProgress(db, userId, "form", form.id, "learning");
  const progress = (await db.select().from(learningProgress).where(eq(learningProgress.formId, form.id)).get())!;

  const [card] = await describeCards(db, userId, [progress.id], { mode: "form", dayStart: new Date() });
  expect(card).toMatchObject({ text: "じゃない", baseForm: "だ", meanings: ["ist nicht", "sind nicht"], baseMeanings: ["sein (Kopula)", "ist", "sind"] });
  expect(card.examples.map((example) => example.text)).toEqual(["これじゃない"]);

  const words = await getEpisodeVocabulary(db, mediaUnitId, { mode: "form", userId });
  expect(words.find((word) => word.text === "じゃない")?.meanings).toEqual(["ist nicht", "sind nicht"]);
  expect(words.find((word) => word.text === "で")?.meanings).toEqual(["sein (Kopula)", "ist", "sind"]);

  const notes = await ankiNotes(db, tokenizer, userId, { mode: "form", words: "all", dayStart: new Date() });
  expect(notes.find((note) => note.fields.Word === "じゃない")?.fields.Meaning).toBe("ist nicht<br>sind nicht");
});
