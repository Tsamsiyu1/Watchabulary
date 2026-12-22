import Database from "better-sqlite3";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ankiNotes, exportToAnki } from "../src/anki/export.js";
import { ankiText } from "../src/anki/furigana.js";
import { ankiFields } from "../src/anki/package.js";
import type { Db } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { startStudy } from "../src/study/studies.js";
import { createTestDb } from "./helpers/db.js";

const dictionary: Dictionary = {
  async lookup(baseForm) {
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm === "食べる" ? "to eat" : `<${baseForm}>` }] };
  },
};
const now = new Date("2026-03-01T10:00:00Z");
const dayStart = new Date("2026-03-01T04:00:00Z");

let tokenizer: Tokenizer;
let db: Db;
let anna: number;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  anna = (await db.insert(users).values({ username: "anna" }).returning().all())[0].id;
  const { mediaId } = await importSubtitles(db, tokenizer, dictionary, {
    content: "1\n00:00:01,000 --> 00:00:02,000\n昨日パンを食べました\n",
    media: { title: "Conan", type: "anime" },
    unit: { type: "episode", season: 1, number: 3 },
  });
  await startStudy(db, anna, { mediaId });
});

describe("Anki-Felder", () => {
  it("setzt Lesungen nur über die Kanji", () => {
    expect(ankiText("お客様", { furigana: [{ start: 0, end: 3, reading: "おきゃくさま" }] })).toBe("お 客様[きゃくさま]");
    expect(ankiText("食べる", { furigana: [{ start: 0, end: 3, reading: "たべる" }] })).toBe("食[た]べる");
  });

  it("hebt das Wort hervor und maskiert HTML", () => {
    expect(ankiText("<a>\n猫", { bold: { start: 4, end: 5 } })).toBe("&lt;a&gt;<br><b>猫</b>");
    expect(ankiText("[音]猫", { furigana: [{ start: 3, end: 4, reading: "ねこ" }], bold: { start: 3, end: 4 } })).toBe("［音］<b> 猫[ねこ]</b>");
  });
});

describe("Anki-Export", () => {
  it("füllt die Felder einer Form", async () => {
    const notes = await ankiNotes(db, tokenizer, anna, { mode: "form", words: "all", dayStart });
    expect(notes.map((note) => note.fields.Word)).toEqual(["昨日", "パン", "食べました"]);
    expect(notes[1].fields.Meaning).toBe("&lt;パン&gt;");
    expect(notes[2]).toMatchObject({
      schedule: null,
      fields: {
        Reading: "食[た]べました",
        Meaning: "ate",
        "Base form": "食[た]べる",
        Grammar: "polite · past",
        Sentence: "昨日パンを<b>食べました</b>",
        "Sentence furigana": "昨日[きのう]パンを<b> 食[た]べました</b>",
        Source: "Conan · S1E3",
      },
    });
  });

  it("übernimmt Abstand und Fälligkeit, mit „started“ nur begonnene Wörter", async () => {
    const card = (await getNextCard(db, anna, { mode: "form", dayStart, now }))!;
    await answerCard(db, anna, card.progressId, ratings.easy, now);
    const [note, ...rest] = await ankiNotes(db, tokenizer, anna, { mode: "form", words: "started", dayStart });
    expect(rest).toEqual([]);
    expect(note.schedule).toMatchObject({ reps: 1, lapses: 0 });
    expect(note.schedule!.interval).toBeGreaterThan(1);
    expect(note.schedule!.due).toBe(note.schedule!.interval);
    // Zwei Monate später ist sie überfällig
    const [late] = await ankiNotes(db, tokenizer, anna, { mode: "form", words: "started", dayStart: new Date(dayStart.getTime() + 300 * 86_400_000) });
    expect(late.schedule!.due).toBeLessThan(0);
  });

  it("schreibt eine lesbare Datei mit gleichbleibenden Kennungen", async () => {
    const read = async (at: Date) => {
      const file = (await exportToAnki(db, tokenizer, anna, { mode: "form", words: "all", dayStart, now: at }))!;
      // Erste Datei im ZIP: 30 Byte Kopf, Name, Daten
      const start = 30 + file.readUInt16LE(26);
      expect(file.subarray(30, start).toString()).toBe("collection.anki2");
      const collection = new Database(inflateRawSync(file.subarray(start, start + file.readUInt32LE(18))));
      const notes = collection.prepare("SELECT guid, flds, tags FROM notes ORDER BY id").all() as { guid: string; flds: string; tags: string }[];
      expect(collection.prepare("SELECT count(*) AS n FROM cards").get()).toEqual({ n: notes.length });
      collection.close();
      return notes;
    };
    const notes = await read(now);
    expect(notes[2].flds.split("\x1f")).toHaveLength(ankiFields.length);
    expect(new Set(notes.map((note) => note.guid)).size).toBe(3);
    expect((await read(new Date(now.getTime() + 1e9))).map((note) => note.guid)).toEqual(notes.map((note) => note.guid));
  });

  it("gibt ohne Wörter nichts aus", async () => {
    expect(await exportToAnki(db, tokenizer, anna, { mode: "lemma", words: "all", dayStart })).toBeNull();
  });
});
