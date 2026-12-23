import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { lemmaMeanings, lemmas, users } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import type { ToolsFor } from "../src/lib/language-tools.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { exportList, importList } from "../src/lists/list-file.js";
import { addVocabulary, addWords, createList, deleteList, getLists, getListWords, removeListWord, updateListWord } from "../src/lists/lists.js";
import { answerCard, getNextCard, getReviewCounts, ratings } from "../src/review/review.js";
import { buildApp } from "../src/server/app.js";
import { listCards } from "../src/study/jlpt-cards.js";
import { setNewCardOrder } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { getEpisodeVocabulary } from "../src/vocabulary/episode-vocabulary.js";
import { isLearnable } from "../src/vocabulary/learnable.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");
const known: Record<string, string> = { 猫: "cat", 見る: "to see", 馬: "horse", 食べる: "to eat" };
const dictionary: Dictionary = {
  lookup: async (word) => (known[word] ? { jmdictId: word, reading: null, meanings: [{ language: "eng", text: known[word] }] } : null),
};
const details = { name: "Naruto", description: "", author: "" };
const dayStart = new Date(0);

let tokenizer: Tokenizer;
let toolsFor: ToolsFor;
let db: Db;
let anna: number;
let ben: number;
let list: number;

const lemma = async (word: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, word)).get())!;
const importEpisode = async (lines: string[]) =>
  (await importSubtitles(db, tokenizer, dictionary, { content: srt(lines), media: { title: "Naruto", type: "anime" }, unit: { type: "episode", season: 1, number: 3 } }))
    .mediaUnitId;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
  toolsFor = async () => ({ tokenizer, dictionary });
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  [{ id: anna }, { id: ben }] = await db.insert(users).values([{ username: "anna" }, { username: "ben" }]).returning({ id: users.id }).all();
  list = await createList(db, anna, details);
});

describe("Vokabellisten", () => {
  it("nimmt getippte Wörter als Grundform auf und lässt Ausdrücke ganz", async () => {
    const add = (word: string) => addWords(db, toolsFor, anna, list, [{ word }]);
    expect(await add("食べました")).toEqual({ added: 1, skipped: 0 });
    expect(await add("食べる")).toEqual({ added: 0, skipped: 1 });
    await add("影分身の術");
    expect(await add("cat")).toEqual({ added: 0, skipped: 1 });
    for (const mode of ["form", "lemma"] as const) {
      const items = await getListWords(db, anna, mode, list);
      expect(items).toMatchObject([
        { text: "食べる", kind: mode, meanings: ["to eat"], ownMeanings: false, occurrenceCount: 0, hasScene: false, forms: [] },
        { text: "影分身の術", meanings: [], reading: expect.stringMatching(/^[ぁ-ん]+$/) },
      ]);
    }
  });

  it("nimmt Wörter einer Folge mit ihrer Herkunft auf, Formen eines Wortes nur einmal", async () => {
    const mediaUnitId = await importEpisode(["猫を見た。", "猫が見ます。"]);
    const vocabulary = await getEpisodeVocabulary(db, mediaUnitId, { mode: "form" });
    expect(vocabulary).toHaveLength(3);
    expect(await addVocabulary(db, anna, list, { kind: "form", ids: vocabulary.map((item) => item.id), mediaUnitId })).toEqual({ added: 2, skipped: 0 });
    const items = await getListWords(db, anna, "form", list);
    expect(items.map((item) => [item.baseForm, item.occurrenceCount])).toEqual([["猫", 2], ["見る", 2]]);
    expect(items[0].source).toEqual({ title: "Naruto", season: 1, episode: 3 });
  });

  it("behält eigene Angaben in der Liste und ändert das Wort der anderen nicht", async () => {
    await addWords(db, toolsFor, anna, list, [{ word: "猫" }]);
    const [{ listWordId }] = await getListWords(db, anna, "lemma", list);
    await updateListWord(db, anna, list, listWordId, { reading: "ニャンコ", meanings: ["kitty"], note: "süß" });
    expect(await getListWords(db, anna, "lemma", list)).toMatchObject([{ reading: "ニャンコ", meanings: ["kitty"], note: "süß", ownMeanings: true }]);
    const { id, reading } = await lemma("猫");
    expect(reading).toBe("ねこ");
    expect(await db.select({ meaning: lemmaMeanings.meaning }).from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).all()).toEqual([{ meaning: "cat" }]);
    // Wie im Wörterbuch oder leer: keine eigene Angabe mehr
    await updateListWord(db, anna, list, listWordId, { reading: "ねこ", meanings: ["cat"], note: "" });
    expect(await getListWords(db, anna, "lemma", list)).toMatchObject([{ reading: "ねこ", meanings: ["cat"], ownMeanings: false }]);
  });

  it("gehört nur ihrem Nutzer", async () => {
    await addWords(db, toolsFor, anna, list, [{ word: "猫" }]);
    const [{ listWordId }] = await getListWords(db, anna, "lemma", list);
    expect(await getLists(db, ben, "form")).toEqual([]);
    for (const action of [
      () => getListWords(db, ben, "form", list),
      () => exportList(db, ben, list),
      () => addWords(db, toolsFor, ben, list, [{ word: "馬" }]),
      () => addVocabulary(db, ben, list, { kind: "lemma", ids: [1] }),
      () => updateListWord(db, ben, list, listWordId, { reading: null, meanings: [], note: "x" }),
      () => removeListWord(db, ben, list, listWordId),
      () => deleteList(db, ben, list),
    ]) {
      await expect(action()).rejects.toMatchObject({ status: 404 });
    }
    expect(await listCards(db, ben, "form", list)).toEqual([]);
  });

  it("zählt den Lernstand", async () => {
    await addWords(db, toolsFor, anna, list, [{ word: "猫" }, { word: "馬" }, { word: "見る" }]);
    await setProgress(db, anna, "lemma", (await lemma("猫")).id, "known");
    await setProgress(db, anna, "lemma", (await lemma("馬")).id, "learning");
    await createList(db, anna, { ...details, name: "Leer" });
    expect(await getLists(db, anna, "lemma")).toMatchObject([
      { name: "Leer", words: 0, learned: 0 },
      { name: "Naruto", words: 3, learned: 1, planned: 1, learning: 0 },
    ]);
  });
});

describe("Weitergeben als Datei", () => {
  it("kommt beim anderen vollständig an", async () => {
    await addWords(db, toolsFor, anna, list, [
      { word: "猫", note: "S1", source: { title: "Naruto", season: 1, episode: 3 } },
      { word: "影分身の術", reading: "かげぶんしんのじゅつ", meanings: ["Shadow Clone Technique"] },
    ]);
    const file = JSON.parse(JSON.stringify(await exportList(db, anna, list)));
    expect(file).toMatchObject({ format: "watchabulary-list", version: 1, name: "Naruto" });

    // Auf einem anderen Server ohne diese Wörter
    await db.delete(lemmas).run();
    const { id, added, skipped } = await importList(db, toolsFor, ben, file);
    expect({ added, skipped }).toEqual({ added: 2, skipped: 0 });
    expect(await exportList(db, ben, id)).toEqual(file);
    // Fremde Bedeutungen landen nicht im gemeinsamen Wörterbuch
    expect((await db.select().from(lemmaMeanings).all()).map((row) => row.meaning)).toEqual(["cat"]);
  });

  it("nimmt von Hand geschriebene Dateien mit den nötigsten Angaben", async () => {
    const { id, added, skipped } = await importList(db, toolsFor, ben, {
      format: "watchabulary-list", version: 1, name: "Kurz", words: [{ word: "食べました" }, { word: "hello" }, { word: "馬", pos: "QUATSCH" }],
    });
    expect({ added, skipped }).toEqual({ added: 2, skipped: 1 });
    expect((await getListWords(db, ben, "lemma", id)).map((item) => item.baseForm)).toEqual(["食べる", "馬"]);
  });

  it("lehnt anderes ab, ohne etwas anzulegen", async () => {
    const file = { format: "watchabulary-list", version: 1, name: "X", words: [] };
    await expect(importList(db, toolsFor, ben, { hello: 1 })).rejects.toThrow(/not a Watchabulary list/);
    await expect(importList(db, toolsFor, ben, null)).rejects.toThrow(/not a Watchabulary list/);
    await expect(importList(db, toolsFor, ben, { ...file, version: 3 })).rejects.toThrow(/newer version/);
    await expect(importList(db, toolsFor, ben, { ...file, words: [{ word: "猫" }, { word: 5 }] })).rejects.toThrow(/word 2/);
    expect(await getLists(db, ben, "form")).toEqual([]);
  });
});

describe("Listen im Trainer", () => {
  const study = async (mode: "form" | "lemma", userId = anna) => ({ mode, dayStart, listId: list, cards: await listCards(db, userId, mode, list) });

  it.each(["form", "lemma"] as const)("fragt Wörter ohne Fundstelle ab, in der Reihenfolge der Liste (%s)", async (mode) => {
    await addWords(db, toolsFor, anna, list, [{ word: "馬" }, { word: "影分身の術", meanings: ["Shadow Clone"], note: "Technik" }, { word: "猫" }, { word: "犬" }]);
    await importEpisode(["猫を見た。"]);
    // 犬 hat keine Bedeutung
    expect(await getReviewCounts(db, anna, await study(mode))).toMatchObject({ new: 3 });
    // Ausgewählt, aber noch nicht im allgemeinen Trainer
    expect(await getReviewCounts(db, anna, { mode, dayStart })).toMatchObject({ new: 0 });
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const card = (await getNextCard(db, anna, await study(mode)))!;
      seen.push(card.text);
      if (card.text === "影分身の術") {
        expect(card).toMatchObject({ meanings: ["Shadow Clone"], examples: [], listNotes: [{ list: "Naruto", meanings: [], note: "Technik" }] });
      }
      await answerCard(db, anna, card.progressId, ratings.easy);
    }
    expect(seen).toEqual(["馬", "影分身の術", "猫"]);
  });

  it.each(["appearance", "easy", "common"] as const)("zeigt einzeln aufgenommene Listenwörter auch im allgemeinen Trainer (%s)", async (order) => {
    await setNewCardOrder(db, anna, order);
    await importEpisode(["猫を見た。"]);
    await addWords(db, toolsFor, anna, list, [{ word: "影分身の術", meanings: ["Shadow Clone"] }]);
    const { id } = await lemma("影分身の術");
    expect(await isLearnable(db, "lemma", id, anna)).toBe(true);
    expect(await isLearnable(db, "lemma", id, ben)).toBe(false);
    await setProgress(db, anna, "lemma", id, "learning");
    await setProgress(db, anna, "lemma", (await lemma("猫")).id, "learning");
    const first = (await getNextCard(db, anna, { mode: "lemma", dayStart }))!;
    expect(first.text).toBe("猫");
    await answerCard(db, anna, first.progressId, ratings.easy);
    expect((await getNextCard(db, anna, { mode: "lemma", dayStart }))!.text).toBe("影分身の術");
  });
});

describe("API", () => {
  let app: FastifyInstance;
  let cookie: string;
  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url, payload, headers: { cookie } });

  beforeEach(async () => {
    app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    const signUp = await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "carla", password: "geheim123" } });
    cookie = cookieOf(signUp);
  });

  it("führt vom Anlegen über den Export bis zum Import", async () => {
    expect((await app.inject("/api/lists")).statusCode).toBe(401);
    expect((await call("GET", `/api/lists/${list}`)).statusCode).toBe(404);
    expect((await call("POST", "/api/lists", { name: " " })).statusCode).toBe(400);
    const { id } = (await call("POST", "/api/lists", { name: "進撃 / Titan (1)" })).json();
    expect((await call("POST", `/api/lists/${id}/words`, { word: "猫", note: "x" })).json()).toEqual({ added: 1, skipped: 0 });
    expect((await call("POST", `/api/lists/${id}/words`, { word: "猫" })).statusCode).toBe(409);
    expect((await call("POST", `/api/lists/${id}/words`, { kind: "lemma", ids: [(await lemma("猫")).id] })).json()).toEqual({ added: 0, skipped: 1 });
    expect((await call("PUT", `/api/lists/${id}`, { name: "Neu", author: "Carla" })).statusCode).toBe(204);

    const exported = await call("GET", `/api/lists/${id}/export`);
    expect(exported.headers["content-disposition"]).toContain("filename*=UTF-8''Neu.watchabulary.json");
    const copy = (await call("POST", "/api/lists/import", exported.json())).json();
    expect(copy).toMatchObject({ added: 1, skipped: 0 });
    const opened = (await call("GET", `/api/lists/${copy.id}`)).json();
    expect(opened).toMatchObject({ name: "Neu", author: "Carla", words: 1, mode: "form", items: [{ baseForm: "猫", note: "x" }] });

    expect((await call("GET", `/api/review/next?list=${copy.id}`)).json()).toMatchObject({ card: { text: "猫" }, counts: { new: 1 } });
    const word = `/api/lists/${copy.id}/words/${opened.items[0].listWordId}`;
    expect((await call("PUT", word, { reading: null, meanings: ["kitty"], note: "" })).statusCode).toBe(204);
    expect((await call("DELETE", word)).statusCode).toBe(204);
    expect((await call("DELETE", word)).statusCode).toBe(404);
    expect((await call("DELETE", `/api/lists/${copy.id}`)).statusCode).toBe(204);
    expect((await call("GET", "/api/lists")).json()).toMatchObject([{ id, name: "Neu", words: 1 }]);
    await app.close();
  });
});
