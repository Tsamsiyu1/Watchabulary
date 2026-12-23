import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";

import type { Db } from "../src/db/index.js";
import { lemmaMeanings, lemmas, serverSettings } from "../src/db/schema.js";
import type { DictionaryService } from "../src/dictionary/service.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { DeeplError, type DeeplClient } from "../src/translation/deepl.js";
import type { ProcessingStatus } from "../src/vocabulary/process-words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

describe("Wörter ohne Wörterbucheintrag", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let calls: string[];
  let answers: Record<string, string>;
  let deepl: DeeplClient | null;
  let dictionary: Dictionary | null;
  let rechecked: number;
  let wordRetryMs: number | undefined;

  let batches: string[][];
  /** Fehler für die nächsten Anfragen, danach geht es wieder */
  let failures: DeeplError[];
  let left: number;
  const working: DeeplClient = {
    translate: async (text) => (await working.translateMany([text], { from: "ja", to: "en" }))[0]!,
    translateMany: async (texts) => {
      const failure = failures.shift();
      if (failure) throw failure;
      batches.push(texts);
      calls.push(...texts);
      return texts.map((text) => answers[text] ?? text);
    },
    usage: async () => ({ plan: "free" as const, used: 500 - left, limit: 500, key: null, left, periodEnd: null }),
  };

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  beforeEach(async () => {
    db = await createTestDb();
    calls = [];
    batches = [];
    failures = [];
    left = 400;
    wordRetryMs = undefined;
    rechecked = 0;
    answers = {
      "<w>猫</w>が好き。": "I like <w>cats</w>.",
      猫: "Cat.",
      "<w>犬</w>を押す。": "I push <w>the button</w>.",
      犬: "Dog.",
    };
    // Unbekanntes bleibt unübersetzt, wie es DeepL bei Lautmalerei macht
    deepl = working;
    dictionary = { lookup: async (word) => (word === "好き" ? { jmdictId: null, reading: null, meanings: [{ language: "eng", text: "liked" }] } : null) };
    await open();
    cookie = await signUp("marcel");
  });
  afterEach(() => app.close());

  /** Startet den Server, auch noch einmal mit derselben Datenbank */
  async function open() {
    const dictionaryService = {
      busy: false,
      complete: () => {},
      recheck: () => (rechecked++, true),
      idle: async () => {},
      status: async () => ({ error: null }),
    } as unknown as DictionaryService;
    app = await buildApp({
      db,
      tokenizer,
      dictionaryService,
      wordRetryMs,
      get dictionary() {
        return dictionary;
      },
      auth: testAuth({ db }),
      get deepl() {
        return deepl;
      },
    });
    await app.ready();
  }

  const signUp = async (username: string) =>
    cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
  const importText = async (text: string, title = "Test") => {
    const boundary = "x";
    const part = (name: string, value: string, file = "") => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${file}\r\n\r\n${value}\r\n`;
    const payload = `${part("title", title)}${part("type", "movie")}${part("file", `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`, '; filename="a.srt"')}--${boundary}--\r\n`;
    const response = await app.inject({
      method: "POST",
      url: "/api/import",
      headers: { cookie, origin: ORIGIN, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect([response.statusCode, response.body]).toEqual([expect.any(Number), expect.not.stringContaining("error")]);
  };
  const status = async () => (await app.inject({ url: "/api/admin/words/processing?language=ja", headers: { cookie } })).json<ProcessingStatus>();
  const start = (headers: Record<string, string> = { cookie }) =>
    app.inject({ method: "POST", url: "/api/admin/words/processing", headers: { origin: ORIGIN, ...headers }, payload: { language: "ja" } });
  const finished = () => expect.poll(async () => (await status()).running, { timeout: 5000 }).toBeNull();
  const meaningsOf = async (baseForm: string) =>
    (await db.select({ meaning: lemmaMeanings.meaning }).from(lemmaMeanings).innerJoin(lemmas, eq(lemmaMeanings.lemmaId, lemmas.id)).where(eq(lemmas.baseForm, baseForm)).all()).map((row) => row.meaning);

  it("übersetzt neue Wörter nach dem Import und speichert nur, was zum Satz passt", async () => {
    await importText("猫が好き。");
    await importText("犬を押す。", "Zwei");
    await finished();
    expect(await meaningsOf("猫")).toEqual(["Cat"]);
    // "Dog" und "the button" passen nicht zusammen, 押す blieb unübersetzt
    expect(await meaningsOf("犬")).toEqual([]);
    expect(await meaningsOf("押す")).toEqual([]);
    // Was im Wörterbuch steht, kostet nichts
    expect(calls).not.toContain("好き");
    expect((await status()).estimate).toEqual({ words: 2, characters: 0 });
  });

  it("lässt ohne Wörterbuch oder DeepL alles stehen", async () => {
    dictionary = null;
    await importText("猫が好き。");
    await finished();
    expect((await start()).statusCode).toBe(409);
    dictionary = { lookup: async () => null };
    deepl = null;
    await importText("犬を押す。", "Zwei");
    await finished();
    expect(calls).toEqual([]);
    expect(await status()).toMatchObject({ error: null, usage: null });
  });

  it("verarbeitet auf Knopfdruck alle Wörter und schätzt vorher den Verbrauch", async () => {
    deepl = null;
    await importText("猫が好き。");
    await db.update(lemmas).set({ removed: true }).where(eq(lemmas.baseForm, "好き")).run();
    deepl = working;

    const anna = await signUp("anna");
    expect((await start({ cookie: anna })).statusCode).toBe(403);
    // Satz (5) mit Markierung (7) und das Wort (1)
    expect(await status()).toMatchObject({ running: null, result: null, estimate: { words: 1, characters: 13 }, usage: { used: 100, limit: 500, left: 400 } });
    expect((await start()).statusCode).toBe(202);
    await finished();
    expect(rechecked).toBe(1);
    expect(await meaningsOf("猫")).toEqual(["Cat"]);
    expect(await status()).toMatchObject({ result: { found: 1, left: 0 }, error: null, estimate: { words: 0, characters: 0 } });
  });

  it("überschreibt keine Bedeutung von Hand", async () => {
    deepl = null;
    await importText("猫が好き。");
    const { id } = (await db.select().from(lemmas).where(eq(lemmas.baseForm, "猫")).get())!;
    await db.insert(lemmaMeanings).values({ lemmaId: id, language: "eng", meaning: "kitty" }).run();
    deepl = working;
    await start();
    await finished();
    expect(await meaningsOf("猫")).toEqual(["kitty"]);
    expect(calls).toEqual([]);
  });

  const quota = () => new DeeplError("The DeepL quota is used up", 456);
  const tooMany = () => new DeeplError("Too many requests to DeepL. Try again in a moment.", 429);

  it("schickt Wörter und Sätze gebündelt", async () => {
    deepl = null;
    await importText("犬を押す。");
    await importText("猫が好き。", "Zwei");
    deepl = working;
    await start();
    await finished();
    expect(batches).toHaveLength(2);
    expect(batches[0].every((text) => text.includes("<w>"))).toBe(true);
    expect([...batches[1]].sort()).toEqual(["犬", "猫", "押す"].sort());
  });

  it("macht nach zu vielen Anfragen von selbst weiter, ohne doppelt zu bezahlen", async () => {
    await app.close();
    wordRetryMs = 300;
    await open();
    deepl = null;
    await importText("猫が好き。");
    // Die Sätze kommen durch, die Wörter erst beim dritten Versuch
    let count = 0;
    deepl = {
      ...working,
      translateMany: async (...input) => {
        count++;
        if (count === 2 || count === 3) throw tooMany();
        return await working.translateMany(...input);
      },
    };
    await start();
    await finished();
    expect(await status()).toMatchObject({ error: expect.stringContaining("Too many"), waiting: { words: 1 } });
    expect(await meaningsOf("猫")).toEqual([]);
    await expect.poll(() => meaningsOf("猫"), { timeout: 5000 }).toEqual(["Cat"]);
    await finished();
    expect(await status()).toMatchObject({ error: null, waiting: null, result: { found: 1, left: 0 } });
    expect(calls).toEqual(["<w>猫</w>が好き。", "猫"]);
  });

  it("macht nach einem Neustart weiter, auch bei neuen Wörtern eines Imports", async () => {
    failures = [tooMany()];
    await importText("猫が好き。");
    await finished();
    expect(await status()).toMatchObject({ waiting: { words: 1 } });
    await app.close();
    await open();
    await expect.poll(() => meaningsOf("猫"), { timeout: 5000 }).toEqual(["Cat"]);
    await finished();
    // Alles erledigt, beim nächsten Start gibt es nichts mehr zu tun
    expect((await db.select().from(serverSettings).all()).map((row) => row.key)).not.toContain("openWords");
  });

  it("pausiert bei aufgebrauchtem Kontingent, bis wieder etwas da ist", async () => {
    await app.close();
    wordRetryMs = 100;
    await open();
    failures = [quota()];
    left = 0;
    await importText("猫が好き。");
    await new Promise((done) => setTimeout(done, 500));
    expect(calls).toEqual([]);
    expect(await status()).toMatchObject({ error: "The DeepL quota is used up", running: null });
    left = 100;
    await expect.poll(() => meaningsOf("猫"), { timeout: 5000 }).toEqual(["Cat"]);
  });

  it("fragt mit abgelehntem Schlüssel nicht weiter", async () => {
    failures = [new DeeplError("DeepL rejected the API key", 403)];
    await importText("猫が好き。");
    await finished();
    expect(await status()).toMatchObject({ error: "DeepL rejected the API key", waiting: null });
  });
});
