import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { lemmas, media, users, wordForms } from "../src/db/schema.js";
import type { DictionaryService } from "../src/dictionary/service.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { getKanji, isKanji } from "../src/kanji/kanji.js";
import type { Kanjidic } from "../src/kanji/kanjidic.js";
import { strokesFromSvg } from "../src/kanji/strokes.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { setAccess } from "../src/users/access.js";
import { setProgress } from "../src/users/users.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const dictionary: Dictionary = {
  lookup: async (word) => {
    if (word === "見") return { jmdictId: "name:1", reading: "けん", meanings: [{ language: "eng", text: "Ken (surname)" }] };
    const meanings = [{ language: "eng", text: `en ${word}` }, { language: "ger", text: `de ${word}` }];
    return { jmdictId: word, reading: word === "水" ? "みず" : null, meanings };
  },
};
const kanjidic: Kanjidic = new Map([
  ["水", { on: ["スイ"], kun: ["みず", "みず-"], meanings: { de: [], en: ["water"] }, strokeCount: 4, grade: 1, frequency: 223 }],
]);

let tokenizer: Tokenizer;
let db: Db;
let userId: number;

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");
const add = (title: string, lines: string[]) =>
  importSubtitles(db, tokenizer, dictionary, { content: srt(lines), media: { title, type: "anime" }, unit: { type: "episode", season: 1, number: 1 } });
const get = (character: string, options: Partial<Parameters<typeof getKanji>[3]> = {}) =>
  getKanji(db, userId, character, { mode: "lemma", native: "de", kanjidic, dictionary, ...options });
const wordsOf = async (character: string, mode: "form" | "lemma" = "lemma") => (await get(character, { mode })).words.map((word) => word.baseForm);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all();
  await add("Eins", ["水を飲む。", "水を見た。", "水曜日に猫を見た。"]);
});

describe("Kanji-Ansicht", () => {
  it("zeigt Lesungen, Bedeutungen und die Striche in Schreibreihenfolge", async () => {
    const found = await get("水");
    expect(found).toMatchObject({ on: ["スイ"], meanings: ["water"], word: { reading: "みず", meanings: ["de 水"] }, strokeCount: 4, installed: true });
    expect(found.strokes).toHaveLength(4);
    expect(found.strokes!.every((path) => path.startsWith("M"))).toBe(true);
    expect((await get("水", { native: "en" })).word?.meanings).toEqual(["en 水"]);
  });

  it("nimmt deutsche Bedeutungen, sobald die Quelle sie hat", async () => {
    const german: Kanjidic = new Map([["水", { ...kanjidic.get("水")!, meanings: { de: ["Wasser"], en: ["water"] } }]]);
    expect((await get("水", { kanjidic: german })).meanings).toEqual(["Wasser"]);
  });

  it("geht auch ohne geladene Kanji-Daten und ohne Eintrag", async () => {
    expect(await get("猫", { kanjidic: null, dictionary: null })).toMatchObject({ installed: false, meanings: [], word: null, strokeCount: 11 });
    // Ein Familienname ist keine Bedeutung des Kanji
    expect((await get("見")).word).toBeNull();
  });

  it("listet die eigenen Wörter, angefangene zuerst, in beiden Lernmodi", async () => {
    expect(await wordsOf("水")).toEqual(["水", "水曜"]);
    expect(await wordsOf("見", "form")).toEqual(["見る"]);
    const { id } = (await db.select().from(lemmas).where(eq(lemmas.baseForm, "水曜")).get())!;
    await setProgress(db, userId, "lemma", id, "known");
    const [first] = (await get("水")).words;
    expect(first).toMatchObject({ lemmaId: id, stage: "learned" });
    expect(await wordsOf("鳥")).toEqual([]);
  });

  it("verrät keine Wörter aus Titeln, die der Nutzer nicht sehen darf", async () => {
    const { id } = (await db.select().from(media).get())!;
    await setAccess(db, userId, { libraries: null, maxAge: null, allowUnrated: false, titles: [{ mediaId: id, allowed: false }], watchVideos: false, exportMedia: true });
    expect(await wordsOf("水")).toEqual([]);
    // Schon Gelerntes bleibt
    const form = (await db.select().from(wordForms).where(eq(wordForms.surface, "水")).get())!;
    await setProgress(db, userId, "form", form.id, "known");
    expect(await wordsOf("水", "form")).toEqual(["水"]);
  });

  it("antwortet über die API nur beim Japanischlernen und nur auf ein Kanji", async () => {
    const app = await buildApp({ db, tokenizer, dictionary, dictionaryService: { kanjidic, installIfMissing() {} } as unknown as DictionaryService, auth: testAuth({ db }) });
    const signUp = await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "anna", password: "geheim123" } });
    const headers = { cookie: cookieOf(signUp) };
    const request = (character: string) => app.inject({ url: `/api/kanji/${encodeURIComponent(character)}`, headers });
    expect((await app.inject({ url: `/api/kanji/${encodeURIComponent("水")}` })).statusCode).toBe(401);
    expect((await request("水")).json()).toMatchObject({ character: "水", meanings: ["water"] });
    for (const wrong of ["み", "水曜", "々", "%"]) expect((await request(wrong)).statusCode).toBe(400);
    await db.update(users).set({ nativeLanguage: "de", learningLanguage: "en" }).where(eq(users.username, "anna")).run();
    expect((await request("水")).statusCode).toBe(404);
    await app.close();
  });

  it("erkennt Kanji und liest Pfade aus KanjiVG", () => {
    expect(["水", "𠮟"].every(isKanji)).toBe(true);
    expect(["", "あ", "水水", "a"].some(isKanji)).toBe(false);
    expect(strokesFromSvg('<g id="x"><path id="a" kvg:type="㇐" d="M1,2c3,4"/><path id="b" d="M5,6"/></g>')).toEqual(["M1,2c3,4", "M5,6"]);
  });
});
