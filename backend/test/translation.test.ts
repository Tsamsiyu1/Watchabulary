import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { lemmas, lineTranslations, occurrences, subtitles } from "../src/db/schema.js";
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

  it("wiederholt bei zu vielen Anfragen einmal", async () => {
    const busy = fakeDeepl((_call, count) => (count === 1 ? status(429) : undefined));
    expect(await createDeeplClient({ apiKey: "k:fx", fetch: busy.fetch, retryDelayMs: 0 }).translate("犬", "", JA_EN)).toBe("EN(犬).");
    const always = fakeDeepl(() => status(529));
    await expect(createDeeplClient({ apiKey: "k:fx", fetch: always.fetch, retryDelayMs: 0 }).translate("犬", "", JA_EN)).rejects.toThrow(/Too many/);
    expect(always.calls).toHaveLength(2);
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

  it("übersetzt Zeile und Wort mit Kontext, aber nur einmal", async () => {
    const url = await place("してくれません");
    const expected = { sentence: "EN(いいかげんにしてくれませんか？).", word: "EN(してくれません)" };
    // Zwei gleichzeitige Anfragen teilen sich das Ergebnis
    const both = await Promise.all([get(url), get(url)]);
    expect(both.map((r) => r.json())).toEqual([expected, expected]);
    expect(api.calls).toHaveLength(2);
    expect(api.calls.map((c) => [c.body!.text[0], c.body!.context])).toEqual([
      ["いいかげんにしてくれませんか？", "猫がいた。\nはい。"],
      ["してくれません", "猫がいた。\nいいかげんにしてくれませんか？\nはい。"],
    ]);
    expect((await get(url)).json()).toEqual(expected);
    expect(api.calls).toHaveLength(2);

    await deleteMediaUnit(db, unitId);
    expect(await db.select().from(lineTranslations).all()).toEqual([]);
  });

  it("schlägt Admins eine Bedeutung für ein Wort vor und übersetzt den Satz, einmal bezahlt", async () => {
    const { id } = (await db.select().from(lemmas).all()).find((lemma) => lemma.baseForm === "猫")!;
    const ask = (headers: Record<string, string>, word: number | string = id) =>
      app.inject({ method: "POST", url: `/api/admin/words/${word}/translation`, headers: { origin: ORIGIN, ...headers } });
    const anna = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "anna", password: "geheim123" } }),
    );
    expect((await ask({ cookie: anna })).statusCode).toBe(403);
    expect((await ask({ cookie }, 999)).statusCode).toBe(404);
    expect((await ask({ cookie }, "x")).statusCode).toBe(400);
    expect(api.calls).toHaveLength(0);

    expect((await ask({ cookie })).json()).toEqual({ meaning: "EN(猫)", sentence: "EN(猫がいた。)." });
    expect((await ask({ cookie })).json()).toEqual({ meaning: "EN(猫)", sentence: "EN(猫がいた。)." });
    expect(api.calls.map((c) => [c.body!.text[0], c.body!.context])).toEqual([
      ["猫がいた。", "いいかげんにしてくれませんか？\nはい。"],
      ["猫", "猫がいた。\nいいかげんにしてくれませんか？\nはい。"],
    ]);
    // Auch die Lernkarte nimmt Wort und Satz aus dem Speicher
    expect((await get(await place("猫"))).json()).toEqual({ sentence: "EN(猫がいた。).", word: "EN(猫)" });
    expect(api.calls).toHaveLength(2);

    deepl = null;
    expect((await ask({ cookie })).statusCode).toBe(404);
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
