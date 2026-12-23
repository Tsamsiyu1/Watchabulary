import { eq } from "drizzle-orm";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Grade } from "ts-fsrs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createBackup } from "../src/backup/create.js";
import { BackupError, packBackup, unpackBackup } from "../src/backup/file.js";
import type { Backup } from "../src/backup/format.js";
import { restoreBackup } from "../src/backup/restore.js";
import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, reviewLogs, users, vocabularyLists, wordForms } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { answerCard, getNextCard, ratings } from "../src/review/review.js";
import { buildApp } from "../src/server/app.js";
import { addWords, createList, getLists, getListWords, removeListWord, updateList, updateListWord } from "../src/lists/lists.js";
import { listStudies, startStudy } from "../src/study/studies.js";
import { setLearningMode, setNewCardsPerDay, setProgressPositions, setTheme } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";
import { correctWord } from "../src/vocabulary/corrections.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const dictionary: Dictionary = {
  async lookup(baseForm) {
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: `dictionary: ${baseForm}` }] };
  },
};
const DAY = 86_400_000;
const start = new Date("2026-03-01T10:00:00Z");
const dayStart = new Date("2026-03-01T04:00:00Z");

let tokenizer: Tokenizer;
let db: Db;
let anna: number;

const addUser = async (username: string) => (await db.insert(users).values({ username }).returning().all())[0].id;
const addEpisode = (number: number, text: string) =>
  importSubtitles(db, tokenizer, dictionary, {
    content: `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`,
    media: { title: "Conan", type: "anime" },
    unit: { type: "episode", season: 1, number },
  });
const restore = (userId: number, backup: Backup, options: { replace?: boolean; trusted?: boolean } = {}) =>
  restoreBackup(db, userId, backup, { toolsFor: async () => ({ tokenizer, dictionary }), replace: false, trusted: true, ...options });
/** Lernstand eines Nutzers nach Form, unabhängig von IDs */
const progressOf = async (userId: number) =>
  Object.fromEntries(
    (await db
      .select({ surface: wordForms.surface, progress: learningProgress })
      .from(learningProgress)
      .innerJoin(wordForms, eq(wordForms.id, learningProgress.formId))
      .where(eq(learningProgress.userId, userId))
      .all())
      .map(({ surface, progress: { id: _, userId: __, formId: ___, ...rest } }) => [surface, rest]),
  );
const formId = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!.id;
const answerNext = async (userId: number, now: Date, rating: Grade = ratings.good) => {
  const card = (await getNextCard(db, userId, { mode: "form", dayStart, now }))!;
  await answerCard(db, userId, card.progressId, rating, now);
  return card.text;
};

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
  anna = await addUser("anna");
  const { mediaId } = await addEpisode(1, "昨日パンを食べました");
  await startStudy(db, anna, { mediaId });
});

describe("Backup", () => {
  it("stellt auf einem leeren Server alles wieder her", async () => {
    await answerNext(anna, start);
    await answerNext(anna, start, ratings.easy);
    await setProgress(db, anna, "form", await formId("食べました"), "known");
    await setNewCardsPerDay(db, anna, 7);
    const before = await progressOf(anna);
    const backup = await unpackBackup(await packBackup(await createBackup(db, anna)));

    db = await createTestDb();
    const again = await addUser("anna");
    expect(await restore(again, backup)).toEqual({ restored: 3, kept: 0, skipped: 0, reviews: 2, missingMedia: ["Conan"], lists: 0 });
    expect(await progressOf(again)).toEqual(before);
    expect((await db.select().from(users).where(eq(users.id, again)).get())!.newCardsPerDay).toBe(7);

    // Der Import danach findet die Wörter wieder, der Stand bleibt
    await addEpisode(1, "昨日パンを食べました");
    expect(await progressOf(again)).toEqual(before);
    expect(await restore(again, backup)).toMatchObject({ reviews: 0, missingMedia: [] });
    expect(await listStudies(db, again)).toMatchObject([{ kind: "series" }]);
    expect((await createBackup(db, again)).words).toEqual(backup.words);
  });

  it("behält beim Zusammenführen den neueren Stand je Wort", async () => {
    const first = await answerNext(anna, start);
    const backup = await createBackup(db, anna);
    // Dann ist die Karte wieder fällig
    expect(await answerNext(anna, new Date(start.getTime() + 30 * DAY))).toBe(first);
    const later = await progressOf(anna);

    expect(await restore(anna, backup)).toMatchObject({ restored: 2, kept: 1, reviews: 0 });
    expect(await progressOf(anna)).toEqual(later);
    expect(later[first].card).toMatchObject({ reps: 2 });
  });

  it("ergänzt fehlende Bewertungen auch bei weitergelernten Wörtern", async () => {
    const first = await answerNext(anna, start);
    const backup = await createBackup(db, anna);
    await db.delete(reviewLogs).run();
    await setProgress(db, anna, "form", await formId(first), "known");

    expect(await restore(anna, backup)).toMatchObject({ kept: 1, reviews: 1 });
    expect((await progressOf(anna))[first].status).toBe("known");
  });

  it("ersetzt auf Wunsch den ganzen Lernstand, auch Einstellungen", async () => {
    await answerNext(anna, start);
    const backup = await createBackup(db, anna);
    const before = await progressOf(anna);

    await answerNext(anna, new Date(start.getTime() + DAY));
    await setNewCardsPerDay(db, anna, 3);
    const extra = await addEpisode(2, "猫がいる");
    await setProgress(db, anna, "form", await formId("猫"), "known");
    expect(extra.mediaUnitId).toBeGreaterThan(0);

    await restore(anna, backup, { replace: true });
    const after = await progressOf(anna);
    expect(after).toMatchObject(before);
    // Neue Folge der gelernten Serie: ihre Wörter sind dabei, aber noch nicht gelernt
    expect(after["猫"]).toMatchObject({ status: "learning", card: null, lastSeenAt: null });
    expect((await db.select().from(users).where(eq(users.id, anna)).get())!.newCardsPerDay).toBe(20);
  });

  it("lässt andere Nutzer in Ruhe", async () => {
    const ben = await addUser("ben");
    await setProgress(db, ben, "form", await formId("パン"), "ignored");
    const before = await progressOf(ben);
    await restore(anna, await createBackup(db, anna), { replace: true });
    expect(await progressOf(ben)).toEqual(before);
  });

  it("behält Einstellungen, wenn schon gelernt wurde", async () => {
    await answerNext(anna, start);
    const backup = await createBackup(db, anna);
    await setLearningMode(db, anna, "lemma");
    await restore(anna, backup);
    expect((await db.select().from(users).where(eq(users.id, anna)).get())!.learningMode).toBe("lemma");
  });

  it("sichert auch Grundformen, Staffeln und einzelne Folgen", async () => {
    const ben = await addUser("ben");
    await setLearningMode(db, ben, "lemma");
    const { mediaId, mediaUnitId } = await addEpisode(2, "猫がいる");
    await startStudy(db, ben, { mediaUnitId });
    const backup = await createBackup(db, ben);
    expect(backup.studies).toEqual([{ language: "ja", title: "Conan", type: "anime", kind: "episode", season: 1, number: 2 }]);
    expect(backup.words.every((word) => word.form === null)).toBe(true);

    await startStudy(db, ben, { mediaId, season: 1 });
    expect((await createBackup(db, ben)).studies).toEqual([{ language: "ja", title: "Conan", type: "anime", kind: "season", season: 1, number: null }]);
    await restore(ben, backup, { replace: true });
    expect(await listStudies(db, ben)).toMatchObject([{ kind: "episode", mediaUnitId }]);
  });

  it("legt für Nutzer ohne Admin-Rechte nur an, was die Textanalyse bestätigt", async () => {
    const backup = await createBackup(db, anna);
    for (const word of backup.words) word.meanings = [{ language: "eng", text: "made up" }];
    backup.words.push({ ...backup.words[0], baseForm: "ただの嘘です", form: null });

    db = await createTestDb();
    const ben = await addUser("ben");
    expect(await restore(ben, backup, { trusted: false })).toMatchObject({ restored: 3, skipped: 1 });
    expect((await db.select().from(lemmas).all()).map((l) => l.baseForm)).not.toContain("ただの嘘です");
    expect((await db.select().from(lemmaMeanings).all()).every((m) => m.meaning.startsWith("dictionary: "))).toBe(true);
  });

  it("ändert vorhandene Wörter nie, auch nicht für Admins", async () => {
    const backup = await createBackup(db, anna);
    for (const word of backup.words) word.meanings = [{ language: "eng", text: "made up" }];
    await restore(anna, backup, { replace: true });
    expect(await db.select().from(lemmaMeanings).where(eq(lemmaMeanings.meaning, "made up")).all()).toEqual([]);
  });

  it("lässt bei einem Fehler alles, wie es war", async () => {
    await answerNext(anna, start);
    const before = await progressOf(anna);
    const backup = await createBackup(db, anna);
    // Ungültig für die Datenbank, an unpackBackup vorbei
    backup.words[0].reviews = [{ ...backup.words[0].reviews[0], rating: null as unknown as number }];
    await expect(restore(anna, backup, { replace: true })).rejects.toThrow();
    expect(await progressOf(anna)).toEqual(before);
    expect(await db.select().from(reviewLogs).where(eq(reviewLogs.userId, anna)).all()).toHaveLength(1);
  });

  it("lehnt fremde, beschädigte und neuere Dateien ab", async () => {
    const backup = await createBackup(db, anna);
    const file = (data: unknown) => unpackBackup(gzipSync(JSON.stringify(data)));
    await expect(unpackBackup(Buffer.from("hello"))).rejects.toThrow(BackupError);
    await expect(unpackBackup(Buffer.from([0x1f, 0x8b, 1, 2]))).rejects.toThrow("not a Watchabulary backup");
    await expect(file({ words: [] })).rejects.toThrow("not a Watchabulary backup");
    await expect(file({ ...backup, version: 5 })).rejects.toThrow("newer version");
    await expect(file({ ...backup, words: [{ ...backup.words[0], status: "x" }] })).rejects.toThrow("damaged");
    await expect(file({ ...backup, words: [{ ...backup.words[0], baseForm: "a\0" }] })).rejects.toThrow("damaged");
    // Entpackt geht es auch
    expect(await unpackBackup(gunzipSync(await packBackup(backup)))).toEqual(backup);
  });
});

describe("Vokabellisten im Backup", () => {
  const toolsFor = async () => ({ tokenizer, dictionary });
  const details = { name: "Naruto", description: "Ninja", author: "Anna" };
  /** Alle Listen ohne IDs */
  const listsOf = async (userId: number) => {
    const lists = [];
    for (const { id, name, description, author } of await getLists(db, userId, "form")) {
      const words = await getListWords(db, userId, "form", id);
      lists.push({ name, description, author, words: words.map(({ baseForm, pos, reading, meanings, ownMeanings, note, source }) => ({ baseForm, pos, reading, meanings, ownMeanings, note, source })) });
    }
    return lists;
  };
  let list: number;

  beforeEach(async () => {
    list = await createList(db, anna, details);
    await addWords(db, toolsFor, anna, list, [
      { word: "影分身の術", meanings: ["Shadow Clone Technique"], note: "Folge 1", source: { title: "Naruto", season: 1, episode: 1 } },
      { word: "猫" },
      { word: "食べる", meanings: ["to devour"] },
    ]);
  });

  for (const trusted of [true, false]) {
    it(`kommen auf einem leeren Server vollständig zurück (${trusted ? "Admin" : "Nutzer"})`, async () => {
      // Auch der Lernstand eines Ausdrucks, den nur die Liste kennt
      await setProgress(db, anna, "form", await formId("影分身の術"), "learning");
      const before = await listsOf(anna);
      const backup = await unpackBackup(await packBackup(await createBackup(db, anna)));

      db = await createTestDb();
      const again = await addUser("anna");
      expect(await restore(again, backup, { trusted })).toMatchObject({ lists: 1, skipped: 0 });
      expect(await listsOf(again)).toEqual(before);
      expect((await progressOf(again))["影分身の術"]).toMatchObject({ status: "learning" });
      expect((await createBackup(db, again)).lists).toEqual(backup.lists);
      expect(await restore(again, backup, { trusted })).toMatchObject({ lists: 0 });
      expect(await listsOf(again)).toEqual(before);
    });
  }

  it("ergänzt beim Zusammenführen nur, was fehlt", async () => {
    const backup = await createBackup(db, anna);
    const words = await getListWords(db, anna, "form", list);
    await updateList(db, anna, list, { ...details, name: "Umbenannt" });
    await updateListWord(db, anna, list, words[0].listWordId, { reading: null, meanings: ["neu"], note: "neu" });
    await removeListWord(db, anna, list, words[1].listWordId);
    await addWords(db, toolsFor, anna, list, [{ word: "犬" }]);

    expect(await restore(anna, backup)).toMatchObject({ lists: 1 });
    const [merged, ...more] = await listsOf(anna);
    expect(more).toEqual([]);
    expect(merged.name).toBe("Umbenannt");
    expect(merged.words.map((word) => word.baseForm)).toEqual(["影分身の術", "食べる", "犬", "猫"]);
    expect(merged.words[0]).toMatchObject({ meanings: ["neu"], note: "neu" });
  });

  it("ersetzt auf Wunsch alle Listen, nur die eigenen", async () => {
    const before = await listsOf(anna);
    const backup = await createBackup(db, anna);
    const ben = await addUser("ben");
    await createList(db, ben, details);
    await createList(db, anna, { ...details, name: "Später" });
    await addWords(db, toolsFor, anna, list, [{ word: "犬" }]);

    await restore(anna, backup, { replace: true });
    expect(await listsOf(anna)).toEqual(before);
    expect(await getLists(db, ben, "form")).toHaveLength(1);
  });

  it("hält zwei Listen mit gleichem Namen auseinander", async () => {
    await createList(db, anna, details);
    await db.update(vocabularyLists).set({ createdAt: start }).run();
    const backup = await createBackup(db, anna);
    expect(await restore(anna, backup)).toMatchObject({ lists: 0 });
    await restore(anna, backup, { replace: true });
    expect((await listsOf(anna)).map(({ words }) => words.length).sort()).toEqual([0, 3]);
  });

  it("liest Dateien aus der Zeit vor den Listen", async () => {
    const { lists: _, ...old } = await createBackup(db, anna);
    const backup = await unpackBackup(gzipSync(JSON.stringify(old)));
    expect(await restore(anna, backup)).toMatchObject({ lists: 0 });
    expect(await getLists(db, anna, "form")).toHaveLength(1);
  });
});

describe("Darstellung und Korrekturen", () => {
  it("sichert Farben und Balken", async () => {
    const themeColors = { background: "#101010", accent: "#ff8800" };
    await setTheme(db, anna, { theme: "custom", themeColors });
    await setProgressPositions(db, anna, false);
    const backup = await unpackBackup(await packBackup(await createBackup(db, anna)));
    const ben = await addUser("ben");
    await restore(ben, backup);
    expect(await db.select().from(users).where(eq(users.id, ben)).get()).toMatchObject({ theme: "custom", themeColors, progressPositions: false });
    const broken = { ...backup, settings: { ...backup.settings, themeColors: { background: "red", accent: "url(x)" } } };
    await expect(unpackBackup(gzipSync(JSON.stringify(broken)))).rejects.toThrow("damaged");
  });

  it("legt den Stand eines inzwischen berichtigten Wortes beim richtigen ab", async () => {
    await answerNext(anna, start);
    await answerNext(anna, start);
    const list = await createList(db, anna, { name: "Brot", description: "", author: "" });
    await addWords(db, async () => ({ tokenizer, dictionary }), anna, list, [{ word: "パン" }]);
    const backup = await createBackup(db, anna);
    const before = await progressOf(anna);
    const wrong = (await db.select().from(lemmas).where(eq(lemmas.baseForm, "パン")).get())!;
    // Aus パン wird パンを
    await correctWord(
      db,
      { tokenizer, dictionary },
      wrong.id,
      { before: 0, after: 1, baseForm: "パンを", pos: "NOUN", reading: null, meanings: ["bread"], skip: [], remember: true },
      "en",
    );

    await restore(anna, backup, { replace: true });
    const after = await progressOf(anna);
    expect(after["パンを"]).toEqual(before["パン"]);
    expect(after["パン"]).toBeUndefined();
    expect((await getListWords(db, anna, "form", (await getLists(db, anna, "form"))[0].id)).map((word) => word.baseForm)).toEqual(["パンを"]);
    expect((await createBackup(db, anna)).words.find((word) => word.form?.surface === "パンを")!.reviews).toHaveLength(1);
  });
});

describe("API", () => {
  it("sichert, stellt wieder her und exportiert nach Anki", async () => {
    const app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    expect((await app.inject("/api/backup")).statusCode).toBe(401);
    const signUp = await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "carla", password: "geheim123" } });
    const headers = { cookie: cookieOf(signUp) };

    expect((await app.inject({ url: "/api/export/anki", headers })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/export/anki?words=x", headers })).statusCode).toBe(400);
    const id = await formId("パン");
    await app.inject({ method: "PUT", url: `/api/progress/form/${id}`, headers, payload: { status: "learning" } });
    const anki = await app.inject({ url: "/api/export/anki", headers });
    expect(anki.rawPayload.subarray(0, 2).toString()).toBe("PK");

    const backup = (await app.inject({ url: "/api/backup", headers })).rawPayload;
    await app.inject({ method: "PUT", url: `/api/progress/form/${id}`, headers, payload: { status: "ignored" } });
    const send = (mode: string, file: Buffer) =>
      app.inject({
        method: "POST",
        url: `/api/backup/restore?mode=${mode}`,
        headers: { ...headers, "content-type": "multipart/form-data; boundary=x" },
        payload: Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="file"; filename="a.gz"\r\n\r\n'), file, Buffer.from("\r\n--x--\r\n")]),
      });
    expect((await send("x", backup)).statusCode).toBe(400);
    expect((await send("merge", Buffer.from("nope"))).statusCode).toBe(422);
    // Größer als das Limit für Untertitel
    expect((await send("merge", Buffer.alloc(6 * 1024 * 1024, " "))).statusCode).toBe(422);
    expect((await send("merge", Buffer.alloc(31 * 1024 * 1024))).statusCode).toBe(413);
    expect((await send("replace", backup)).json()).toMatchObject({ restored: 1, skipped: 0 });
    const words = await db.select().from(learningProgress).where(eq(learningProgress.formId, id)).all();
    expect(words.map((word) => word.status)).toContain("learning");
    expect(words.map((word) => word.status)).not.toContain("ignored");
    await app.close();
  });
});
