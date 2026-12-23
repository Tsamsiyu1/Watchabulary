import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { lemmas, media, users, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { setProgress } from "../src/users/users.js";
import { getPositions, SECTIONS, type WordPositions } from "../src/vocabulary/positions.js";

/** Zeile i beginnt nach i * 10 Sekunden, die letzte endet am Ende der Folge */
const srt = (lines: string[]) =>
  lines.map((text, i) => `${i + 1}\n00:00:${i}0,000 --> 00:00:${i}9,999\n${text}\n`).join("\n");

const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let ep1: number;
let ep2: number;
let series: number;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  const add = async (lines: string[], number: number) =>
    (
      await importSubtitles(db, tokenizer, dictionary, {
        content: srt(lines),
        media: { title: "Serie", type: "anime" },
        unit: { type: "episode", season: 1, number },
      })
    ).mediaUnitId;
  // Die zweite Folge zuerst, damit die Reihenfolge nicht nur zufällig stimmt
  ep2 = await add(["猫。", "犬。"], 2);
  ep1 = await add(["犬。", "猫と犬。", "犬。", "猫。"], 1);
  series = (await db.select().from(media).get())!.id;
});

const lemma = async (base: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, base)).get())!.id;
/** Abschnitte mit Wörtern: Stelle und Anteil */
const marks = (line: string) => [...line].flatMap((value, i) => (value === "-" ? [] : [`${i}:${value}`]));
const positions = async (mode: "form" | "lemma" = "lemma") => (await getPositions(db, userId, mode, { mediaId: series }))!;

describe("Stellen der gelernten Wörter", () => {
  it("nennt jede Stelle, an der ein Wort vorkommt", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    await setProgress(db, userId, "lemma", await lemma("犬"), "learning");
    const { units } = await positions();
    expect(units[ep1]!.learned).toHaveLength(SECTIONS);
    expect(marks(units[ep1]!.learned)).toEqual(["0:0", "25:i", "50:0", "75:z"]);
    expect(marks(units[ep1]!.planned)).toEqual(["0:z", "25:i", "50:z", "75:0"]);
    expect(marks(units[ep1]!.learning)).toEqual(["0:0", "25:0", "50:0", "75:0"]);
  });

  it("reiht die Folgen einer Serie aneinander", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    expect(marks((await positions()).media.learned)).toEqual(["0:0", "12:i", "25:0", "37:z", "50:z", "75:0"]);
  });

  it("lässt ignorierte Wörter weg", async () => {
    await setProgress(db, userId, "lemma", await lemma("犬"), "ignored");
    expect(marks((await positions()).units[ep1]!.learned)).toEqual(["25:0", "75:0"]);
  });

  it("rechnet für eine einzelne Folge dasselbe aus", async () => {
    await setProgress(db, userId, "lemma", await lemma("猫"), "known");
    const single: WordPositions = (await getPositions(db, userId, "lemma", { unitId: ep2 }))!.media;
    expect(single).toEqual((await positions()).units[ep2]);
    expect(marks(single.learned)).toEqual(["0:z", "50:0"]);
  });

  it("trennt Formen und Grundformen", async () => {
    const form = (await db.select().from(wordForms).where(eq(wordForms.surface, "猫")).get())!;
    await setProgress(db, userId, "form", form.id, "known");
    expect(marks((await positions("form")).units[ep2]!.learned)).toEqual(["0:z", "50:0"]);
    expect(marks((await positions("lemma")).units[ep2]!.learned)).toEqual(["0:0", "50:0"]);
  });

  it("zeigt nichts, was der Nutzer nicht sehen darf", async () => {
    await db.update(users).set({ allLibraries: false }).where(eq(users.id, userId)).run();
    expect(await getPositions(db, userId, "lemma", { mediaId: series })).toBeNull();
    expect(await getPositions(db, userId, "lemma", { unitId: ep1 })).toBeNull();
  });
});
