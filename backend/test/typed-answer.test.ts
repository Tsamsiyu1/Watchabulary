import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import type { Db } from "../src/db/index.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { TextAnalyzer } from "../src/lib/analyzer.js";
import { EnglishTokenizer } from "../src/lib/english/tokenize.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { romajiMatches, soundKey } from "../src/lib/japanese/romaji.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

describe("Romaji", () => {
  it.each([
    ["し", ["shi", "si", "SHI"]],
    ["つづく", ["tsuzuku", "tuduku", "tsudzuku"]],
    ["とうきょう", ["toukyou", "tōkyō", "tôkyô", "tookyoo", "to-kyo-", "Tōkyō"]],
    ["おおきい", ["ookii", "ōkii", "ōkī"]],
    ["せんせい", ["sensei", "sensē", "sensee"]],
    ["コーヒー", ["koohii", "kōhī", "ko-hi-"]],
    ["きって", ["kitte", "kixtute"]],
    ["まっちゃ", ["maccha", "matcha", "mattya"]],
    ["ざっし", ["zasshi", "zassi"]],
    ["しんぶん", ["shinbun", "shimbun", "sinbunn"]],
    ["こんにちは", ["konnichiwa", "konnichiha", "konnnichiwa", "kon'nichiwa"]],
    ["きんえん", ["kin'en", "kinnenn", "kin’en"]],
    ["じゃあ", ["jaa", "zyaa", "jā"]],
    ["パーティー", ["paatii", "pa-ti-", "pātī"]],
    ["を", ["wo", "o"]],
    ["あっ", ["a", "at", "axtu"]],
    ["たべました", ["tabemashita", "tabemasita", "tabe mashita"]],
  ])("erkennt %s in allen üblichen Umschriften", (kana, spellings) => {
    for (const romaji of spellings) expect([romaji, romajiMatches(romaji, kana)]).toEqual([romaji, true]);
  });

  it.each([
    ["おばあさん", "obasan"],
    ["きって", "kite"],
    ["きて", "kitte"],
    ["とうきょう", "tokyo"],
    ["たべました", "tabemash"],
    ["かき", "kagi"],
  ])("unterscheidet %s von %s", (kana, romaji) => expect(romajiMatches(romaji, kana)).toBe(false));

  it("vergleicht Kana nach dem Klang", () => {
    expect(soundKey("トウキョウ")).toBe(soundKey("とおきょー"));
    expect(soundKey("つづく")).toBe(soundKey("つずく"));
    expect(soundKey("おばあさん")).not.toBe(soundKey("おばさん"));
  });
});

const dictionary: Dictionary = { lookup: async () => ({ jmdictId: null, reading: null, meanings: [{ language: "eng", text: "x" }] }) };

describe("Lückentext", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());
  beforeEach(async () => {
    db = await createTestDb();
    app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
    cookie = await signUp("marcel");
  });

  const signUp = async (username: string) =>
    cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
  const send = (method: "PUT" | "POST", url: string, payload?: object, as = cookie) => app.inject({ method, url, headers: { cookie: as, origin: ORIGIN }, payload });

  /** Importiert den Satz und liefert eine Funktion, die das Getippte für eins seiner Wörter prüft */
  async function gap(text: string, word: string, { mode = "form", language = "ja" }: { mode?: string; language?: "ja" | "en" } = {}) {
    const analyzer: TextAnalyzer = language === "ja" ? tokenizer : await EnglishTokenizer.create();
    const { mediaUnitId } = await importSubtitles(db, analyzer, dictionary, {
      content: `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`,
      media: { title: text, type: "movie" },
      unit: { type: "movie" },
    });
    await send("PUT", "/api/settings", { nativeLanguage: language === "ja" ? "en" : "de", learningLanguage: language, learningMode: mode });
    await send("PUT", `/api/media-units/${mediaUnitId}/study`);
    for (;;) {
      const { card } = (await app.inject({ url: `/api/review/next?mediaUnitId=${mediaUnitId}`, headers: { cookie } })).json();
      if (!card) throw new Error(`${word} is not in the trainer`);
      const { subtitleId, positionStart, positionEnd } = card.examples[0];
      if (text.slice(positionStart, positionEnd) !== word) {
        await send("POST", `/api/review/${card.progressId}`, { rating: "easy" });
        continue;
      }
      const request = (typed: string, as = cookie) => send("POST", `/api/review/${card.progressId}/typed`, { text: typed, subtitleId, positionStart }, as);
      return { request, check: async (typed: string) => (await request(typed)).json().result as string };
    }
  }

  it("nimmt Kanji, Kana und Romaji", async () => {
    const { check, request } = await gap("昨日パンを食べました。", "食べました");
    for (const typed of ["食べました", "たべました", "タベマシタ", "tabemashita", "tabemasita", " Tabemashita. "]) expect([typed, await check(typed)]).toEqual([typed, "correct"]);
    for (const typed of ["食べる", "たべる", "taberu"]) expect([typed, await check(typed)]).toEqual([typed, "form"]);
    for (const typed of ["", "nomimashita", "飲みました", "。"]) expect([typed, await check(typed)]).toEqual([typed, "wrong"]);
    expect((await request("x")).json()).toEqual({ result: "wrong", answer: "食べました", reading: "たべました" });
  });

  it("liest das Wort so, wie es im Satz steht", async () => {
    const { check } = await gap("学校に行った。", "行った", { mode: "lemma" });
    expect(await check("itta")).toBe("correct");
    expect(await check("iku")).toBe("form");
  });

  it("nimmt andere Schreibungen desselben Worts, aber kein gleich klingendes", async () => {
    const wakaru = await gap("それはわかる。", "わかる");
    expect(await wakaru.check("分かる")).toBe("correct");
    expect(await wakaru.check("wakaru")).toBe("correct");
    const hashi = await gap("箸で食べる。", "箸");
    expect(await hashi.check("はし")).toBe("correct");
    expect(await hashi.check("橋")).toBe("wrong");
  });

  it("prüft Englisch ohne Groß- und Kleinschreibung", async () => {
    const { check, request } = await gap("The dogs ran home.", "ran", { language: "en" });
    expect(await check(" Ran ")).toBe("correct");
    expect(await check("run")).toBe("form");
    expect(await check("walked")).toBe("wrong");
    expect((await request("ran")).json().reading).toBeNull();
  });

  it("prüft nur eigene Karten und nur deren Wort", async () => {
    const { request } = await gap("猫がいます。", "猫");
    expect((await request("neko", await signUp("anna"))).statusCode).toBe(404);
    const { card } = (await app.inject({ url: "/api/review/next", headers: { cookie } })).json();
    const typed = (payload: object) => send("POST", `/api/review/${card.progressId}/typed`, payload);
    expect((await typed({ text: "neko", subtitleId: card.examples[0].subtitleId, positionStart: 99 })).statusCode).toBe(404);
    expect((await typed({})).statusCode).toBe(400);
    // Ohne Satz gilt das Wort der Karte
    expect((await typed({ text: card.text })).json().result).toBe("correct");
  });
});
