import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { lemmaMeanings, lemmas, lineTranslations, occurrences, subtitles } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { deleteMediaUnit } from "../src/media/media.js";
import { buildApp } from "../src/server/app.js";
import { createDeeplClient, type DeeplClient } from "../src/translation/deepl.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";

const JA_EN = { from: "ja", to: "en" } as const;

interface Call {
  url: URL;
  authorization: string | null;
  body: { text: string[]; context: string; source_lang: string; target_lang: string } | null;
}

/** Attrappe der DeepL-API: übersetzt "x" zu "EN(x)." */
function fakeDeepl(respond: (call: Call, count: number) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const doFetch = (async (input: string, init?: RequestInit) => {
    const call: Call = {
      url: new URL(input),
      authorization: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    return respond(call, calls.length) ?? Response.json({ translations: [{ text: `EN(${call.body?.text[0]}).` }] });
  }) as unknown as typeof fetch;
  return { calls, fetch: doFetch };
}

describe("DeepL-Client", () => {
  const status = (code: number) => new Response("{}", { status: code });

  it("wählt den Server nach dem Schlüssel und schickt den Kontext mit", async () => {
    const api = fakeDeepl();
    await createDeeplClient({ apiKey: "k:fx", fetch: api.fetch }).translate("犬", "犬が走る。", JA_EN);
    await createDeeplClient({ apiKey: "k", fetch: api.fetch }).translate("犬", "", JA_EN);
    expect(api.calls.map((c) => c.url.host)).toEqual(["api-free.deepl.com", "api.deepl.com"]);
    expect(api.calls[0]).toMatchObject({
      authorization: "DeepL-Auth-Key k:fx",
      body: { text: ["犬"], context: "犬が走る。", source_lang: "JA", target_lang: "EN-US" },
    });
    expect(api.calls[0].url.href).not.toContain("k:fx");
  });

  it("versucht bei abgelehntem Schlüssel den anderen Server und bleibt dabei", async () => {
    const api = fakeDeepl((call) => (call.url.host === "api.deepl.com" ? status(403) : undefined));
    const client = createDeeplClient({ apiKey: "k", fetch: api.fetch });
    expect(await client.translate("犬", "", JA_EN)).toBe("EN(犬).");
    await client.translate("猫", "", JA_EN);
    expect(api.calls.map((c) => c.url.host)).toEqual(["api.deepl.com", "api-free.deepl.com", "api-free.deepl.com"]);

    const rejected = createDeeplClient({ apiKey: "k", fetch: fakeDeepl(() => status(403)).fetch });
    await expect(rejected.usage()).rejects.toThrow("DeepL rejected the API key");
  });

  it("meldet den Verbrauch passend zum Tarif", async () => {
    const usage = (apiKey: string, answer: object) =>
      createDeeplClient({ apiKey, fetch: fakeDeepl(() => Response.json(answer)).fetch }).usage();
    const none = 1_000_000_000_000;

    expect(await usage("k:fx", { character_count: 1_000_005, character_limit: 1_000_000 })).toEqual({
      plan: "free",
      used: 1_000_005,
      limit: 1_000_000,
      key: null,
      left: 0,
      periodEnd: null,
    });
    const paid = { character_count: 900, character_limit: none, api_key_character_count: 60, api_key_character_limit: none, end_time: "2027-01-13T09:00:00Z" };
    expect(await usage("k", paid)).toEqual({ plan: "paid", used: 900, limit: null, key: null, left: null, periodEnd: "2027-01-13T09:00:00Z" });
    // Es zählt, was zuerst aufgebraucht ist: das Limit des Kontos oder das des Schlüssels
    expect(await usage("k", { ...paid, character_limit: 1000, api_key_character_limit: 100 })).toMatchObject({ limit: 1000, key: { used: 60, limit: 100 }, left: 40 });
    expect(await usage("k", { ...paid, character_limit: 1000, api_key_character_limit: 500 })).toMatchObject({ left: 100 });
    expect(await usage("k", { ...paid, api_key_character_limit: 0 })).toMatchObject({ limit: null, left: 0 });
  });

  it("erkennt den kostenlosen Tarif auch ohne „:fx“ am Schlüssel", async () => {
    const api = fakeDeepl(({ url }) => (url.host === "api.deepl.com" ? status(403) : Response.json({ character_count: 1, character_limit: 10 })));
    expect(await createDeeplClient({ apiKey: "k", fetch: api.fetch }).usage()).toMatchObject({ plan: "free", left: 9 });
  });

  it("fragt nach aufgebrauchtem Kontingent eine Stunde lang nicht mehr", async () => {
    let now = 0;
    const api = fakeDeepl((_call, count) => (count === 1 ? status(456) : undefined));
    const client = createDeeplClient({ apiKey: "k:fx", fetch: api.fetch, now: () => now });
    await expect(client.translate("犬", "", JA_EN)).rejects.toThrow(/quota/);
    await expect(client.translate("犬", "", JA_EN)).rejects.toThrow(/quota/);
    expect(api.calls).toHaveLength(1);
    now = 61 * 60_000;
    expect(await client.translate("犬", "", JA_EN)).toBe("EN(犬).");
  });

  it("wiederholt bei zu vielen Anfragen, aber nicht endlos", async () => {
    const busy = fakeDeepl((_call, count) => (count < 4 ? status(429) : undefined));
    expect(await createDeeplClient({ apiKey: "k:fx", fetch: busy.fetch, retryDelayMs: 0 }).translate("犬", "", JA_EN)).toBe("EN(犬).");
    const always = fakeDeepl(() => status(529));
    await expect(createDeeplClient({ apiKey: "k:fx", fetch: always.fetch, retryDelayMs: 0 }).translate("犬", "", JA_EN)).rejects.toThrow(/Too many/);
    expect(always.calls).toHaveLength(4);
  });

  it("übersetzt mehrere Texte mit einer Anfrage und ohne Kontext", async () => {
    const all = (texts: string[]) => Response.json({ translations: texts.map((text) => ({ text: text === "leer" ? "" : `EN(${text})` })) });
    const api = fakeDeepl((call) => all(call.body!.text));
    expect(await createDeeplClient({ apiKey: "k:fx", fetch: api.fetch }).translateMany(["犬", "leer", "猫"], JA_EN)).toEqual(["EN(犬)", null, "EN(猫)"]);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].body).not.toHaveProperty("context");

    // Ein Text, den DeepL ablehnt, hält die anderen nicht auf
    const picky = fakeDeepl((call) => (call.body!.text.includes("kaputt") ? status(400) : all(call.body!.text)));
    expect(await createDeeplClient({ apiKey: "k:fx", fetch: picky.fetch }).translateMany(["犬", "鳥", "kaputt", "猫"], JA_EN)).toEqual(["EN(犬)", "EN(鳥)", null, "EN(猫)"]);
  });

  it("wartet im Hintergrund auch Serverfehler ab, bis es abgebrochen wird", async () => {
    const api = fakeDeepl((_call, count) => (count === 1 ? status(503) : count < 6 ? status(429) : undefined));
    let waits = 0;
    const client = createDeeplClient({ apiKey: "k:fx", fetch: api.fetch, retryDelayMs: 0 });
    expect(await client.translateMany(["犬"], JA_EN, { patience: { onWait: () => waits++ } })).toEqual(["EN(犬)."]);
    expect(waits).toBe(5);

    const stop = new AbortController();
    const slow = createDeeplClient({ apiKey: "k:fx", fetch: fakeDeepl(() => status(429)).fetch, retryDelayMs: 60_000 });
    const running = slow.translateMany(["犬"], JA_EN, { patience: { signal: stop.signal } });
    stop.abort();
    await expect(running).rejects.toThrow();
  });
});

describe("Übersetzung auf der Lernkarte", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let unitId: number;
  let api: ReturnType<typeof fakeDeepl>;
  let deepl: DeeplClient | null;

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  beforeEach(async () => {
    db = await createTestDb();
    api = fakeDeepl();
    deepl = createDeeplClient({ apiKey: "k:fx", fetch: api.fetch });
    ({ mediaUnitId: unitId } = await importSubtitles(db, tokenizer, null, {
      content: ["猫がいた。", "いいかげんに\nしてくれませんか？", "はい。"].map((t, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${t}\n`).join("\n"),
      media: { title: "Test", type: "movie" },
      unit: { type: "movie" },
    }));
    app = await buildApp({
      db,
      tokenizer,
      dictionary: null,
      auth: testAuth({ db }),
      get deepl() {
        return deepl;
      },
    });
    cookie = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "marcel", password: "geheim123" } }),
    );
  });

  const get = (url: string, headers: Record<string, string> = { cookie }) => app.inject({ url, headers });
  const place = async (word: string) => {
    const lines = await db.select().from(subtitles).all();
    const found = (await db.select().from(occurrences).all()).find((o) => lines.find((l) => l.id === o.subtitleId)!.text.slice(o.positionStart, o.positionEnd) === word)!;
    return `/api/subtitles/${found.subtitleId}/translation?start=${found.positionStart}&end=${found.positionEnd}`;
  };

  it("übersetzt die Zeile mit markiertem Wort und Kontext, aber nur einmal", async () => {
    const url = await place("してくれません");
    const expected = { sentence: "EN(いいかげんにしてくれませんか？).", word: "してくれません", marks: [[9, 16]], fits: null };
    // Zwei gleichzeitige Anfragen teilen sich das Ergebnis
    const both = await Promise.all([get(url), get(url)]);
    expect(both.map((r) => r.json())).toEqual([expected, expected]);
    expect(api.calls.map((c) => c.body)).toMatchObject([
      { text: ["いいかげんに<w>してくれません</w>か？"], context: "猫がいた。\nはい。", tag_handling: "xml", tag_handling_version: "v2" },
    ]);
    expect((await get(url)).json()).toEqual(expected);
    expect(api.calls).toHaveLength(1);

    await deleteMediaUnit(db, unitId);
    expect(await db.select().from(lineTranslations).all()).toEqual([]);
  });

  /** DeepL antwortet mit diesen Übersetzungen, sonst wie immer */
  const answer = (translations: Record<string, string>) => {
    api = fakeDeepl((call) => {
      const text = translations[call.body!.text[0]];
      return text === undefined ? undefined : Response.json({ translations: [{ text }] });
    });
    deepl = createDeeplClient({ apiKey: "k:fx", fetch: api.fetch });
  };
  const addLines = (lines: string[]) =>
    importSubtitles(db, tokenizer, null, {
      content: lines.map((t, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${t}\n`).join("\n"),
      media: { title: "Mehr", type: "movie" },
      unit: { type: "movie" },
    });
  const lemma = async (baseForm: string) => (await db.select().from(lemmas).all()).find((entry) => entry.baseForm === baseForm)!;
  const know = async (baseForm: string, meanings: string[]) => {
    const { id } = await lemma(baseForm);
    await db.insert(lemmaMeanings).values(meanings.map((meaning, position) => ({ lemmaId: id, language: "eng", meaning, position }))).run();
  };

  it("nimmt das Wort aus dem übersetzten Satz und sagt, welche Bedeutung passt", async () => {
    await know("猫", ["cat", "geisha"]);
    answer({ "<w>猫</w>がいた。": "Tom &amp; <w>the cats</w> were here." });
    expect((await get(await place("猫"))).json()).toEqual({ sentence: "Tom & the cats were here.", word: "the cats", marks: [[6, 14]], fits: ["cat"] });
  });

  it("sagt, wenn keine Bedeutung passt", async () => {
    await know("猫", ["cat"]);
    answer({ "<w>猫</w>がいた。": "There was a <w>wheelbarrow</w>." });
    expect((await get(await place("猫"))).json()).toMatchObject({ word: "wheelbarrow", fits: [] });
  });

  it("lässt die Bedeutung im Satz weg, wenn DeepL die eines anderen Worts markiert", async () => {
    await addLines(["うん、いるよ。", "犬がいるよ。"]);
    await know("うん", ["yes"]);
    await know("いる", ["to be"]);
    answer({ "うん、<w>いる</w>よ。": "<w>Yes</w>, I'm here.", "犬が<w>いる</w>よ。": "A dog <w>exists</w>." });
    const at = async (text: string, start: number) => {
      const { id } = (await db.select().from(subtitles).all()).find((line) => line.text === text)!;
      return `/api/subtitles/${id}/translation?start=${start}&end=${start + 2}`;
    };
    const url = await at("うん、いるよ。", 3);
    expect((await get(url)).json()).toEqual({ sentence: "Yes, I'm here.", word: null, marks: [], fits: null });
    // Eine freie Übersetzung, die zu keinem anderen Wort gehört, bleibt stehen
    expect((await get(await at("犬がいるよ。", 2))).json()).toMatchObject({ word: "exists", fits: [] });
    // Auch keine eigene Bedeutung unter den Beispielsätzen
    expect((await get(url.replace("translation", "meanings"))).json()).toMatchObject([{ meaning: "exists", count: 1 }]);
  });

  it("übersetzt das Wort einzeln, wenn DeepL die Markierung verliert", async () => {
    answer({ "<w>猫</w>がいた。": "It was there.", 猫: "Cat." });
    const expected = { sentence: "It was there.", word: "Cat", marks: [], fits: null };
    expect((await get(await place("猫"))).json()).toEqual(expected);
    answer({ "いいかげんに<w>してくれません</w>か？": "Er <w>hört</w> nicht <w>auf</w>." });
    expect((await get(await place("してくれません"))).json()).toMatchObject({ word: "hört … auf", marks: [[3, 7], [14, 17]] });
  });

  it("fasst Sätze mit derselben Bedeutung zusammen und trennt andere", async () => {
    await know("猫", ["cat"]);
    await addLines(["猫が好き。", "猫を押す。", "猫を運ぶ。", "猫だ。"]);
    answer({
      "<w>猫</w>がいた。": "<w>The cat</w> was here.",
      "<w>猫</w>が好き。": "I like <w>cats</w>.",
      "<w>猫</w>を押す。": "I push <w>the wheelbarrow</w>.",
      "<w>猫</w>を運ぶ。": "I carry <w>wheelbarrows</w>.",
    });
    const url = (await place("猫")).replace("translation", "meanings");
    expect((await get(url)).json()).toEqual([]);
    const lines = await db.select().from(subtitles).all();
    // Der letzte Satz bleibt unübersetzt und zählt deshalb nicht
    for (const line of lines.filter(({ text }) => text.startsWith("猫") && text !== "猫だ。")) await get(`/api/subtitles/${line.id}/translation?start=0&end=1`);
    const calls = api.calls.length;
    // Je Bedeutung ein Satz, möglichst nicht der, der schon auf der Karte steht
    expect((await get(url)).json()).toMatchObject([
      { meaning: "cat", inDictionary: true, count: 2, examples: [{ text: "猫が好き。", sentence: "I like cats." }] },
      { meaning: "the wheelbarrow", inDictionary: false, count: 2, examples: [{ text: expect.stringMatching(/^猫を(押す|運ぶ)。$/) }] },
    ]);
    expect(api.calls).toHaveLength(calls);
    expect((await get(url, {})).statusCode).toBe(401);
    expect((await get("/api/subtitles/999/meanings?start=0")).statusCode).toBe(404);
  });

  it("schlägt Admins Bedeutungen aus den Sätzen vor, einmal bezahlt", async () => {
    const { id } = await lemma("猫");
    const ask = (headers: Record<string, string>, word: number | string = id) =>
      app.inject({ method: "POST", url: `/api/admin/words/${word}/translation`, headers: { origin: ORIGIN, ...headers } });
    const anna = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "anna", password: "geheim123" } }),
    );
    expect((await ask({ cookie: anna })).statusCode).toBe(403);
    expect((await ask({ cookie }, 999)).statusCode).toBe(404);
    expect((await ask({ cookie }, "x")).statusCode).toBe(400);
    expect(api.calls).toHaveLength(0);

    await addLines(["猫がいた。", "猫が好き。", "猫を押す。", "猫を運ぶ。"]);
    answer({ "<w>猫</w>がいた。": "<w>Cat</w> was here.", "<w>猫</w>が好き。": "I like <w>cats</w>.", "<w>猫</w>を押す。": "I push <w>a wheelbarrow</w>." });
    const expected = {
      meanings: ["Cat", "wheelbarrow"],
      examples: [{ text: "猫がいた。", sentence: "Cat was here.", marks: [[0, 3]] }, { text: "猫が好き。" }, { text: "猫を押す。" }],
    };
    expect((await ask({ cookie })).json()).toMatchObject(expected);
    expect((await ask({ cookie })).json()).toMatchObject(expected);
    // Gleiche Sätze nur einmal, und höchstens drei
    expect(api.calls).toHaveLength(3);
    // Auch die Lernkarte nimmt den gespeicherten Satz
    expect((await get(await place("猫"))).json()).toMatchObject({ sentence: "Cat was here.", word: "Cat" });
    expect(api.calls).toHaveLength(3);

    deepl = null;
    expect((await ask({ cookie })).statusCode).toBe(404);
  });

  it("schlägt die Grundform vor, wenn sie dasselbe meint wie der Satz", async () => {
    await addLines(["よく眠った。"]);
    const { id } = await lemma("眠る");
    const ask = async () => (await app.inject({ method: "POST", url: `/api/admin/words/${id}/translation`, headers: { origin: ORIGIN, cookie } })).json().meanings;
    answer({ "よく<w>眠った</w>。": "I <w>slept</w> well.", 眠る: "To sleep." });
    expect(await ask()).toEqual(["To sleep"]);
    await db.delete(lineTranslations).run();
    answer({ "よく<w>眠った</w>。": "I <w>slept</w> well.", 眠る: "To close." });
    expect(await ask()).toEqual(["slept"]);
  });

  it("übersetzt nur Wörter aus Untertiteln und nur für Angemeldete", async () => {
    const url = await place("猫");
    expect((await get(url, {})).statusCode).toBe(401);
    expect((await get(url.replace(/end=\d+/, "end=4"))).statusCode).toBe(404);
    expect((await get("/api/subtitles/999/translation?start=0&end=1")).statusCode).toBe(404);
    expect((await get("/api/subtitles/1/translation?start=a")).statusCode).toBe(400);
    expect(api.calls).toHaveLength(0);
  });

  it("meldet Fehler von DeepL und speichert nichts", async () => {
    deepl = createDeeplClient({ apiKey: "k:fx", fetch: fakeDeepl(() => new Response("", { status: 456 })).fetch });
    const failed = await get(await place("猫"));
    expect([failed.statusCode, failed.json().error]).toEqual([502, "The DeepL quota is used up"]);
    expect(await db.select().from(lineTranslations).all()).toEqual([]);

    expect((await get("/api/features")).json()).toMatchObject({ translation: true });
    deepl = null;
    expect((await get(await place("猫"))).statusCode).toBe(404);
    expect((await get("/api/features")).json()).toMatchObject({ translation: false });
  });
});
