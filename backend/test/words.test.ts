import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { mediaUnits } from "../src/db/schema.js";
import { createTestDb } from "./helpers/db.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import type { AdminWord, WordPage } from "../src/vocabulary/words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";

const known: Record<string, string> = { 犬: "dog", 待つ: "to wait" };
const dictionary: Dictionary = {
  lookup: async (baseForm) =>
    known[baseForm] ? { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: known[baseForm] }] } : null,
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let admin: string;
let user: string;
let unitId: number;

type Method = "GET" | "POST" | "PUT" | "PATCH";
const call = (method: Method, url: string, payload?: object, cookie = admin) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const list = async (query = ""): Promise<WordPage> => (await call("GET", `/api/admin/words${query}`)).json();
const find = async (baseForm: string, filter = "all"): Promise<AdminWord> =>
  (await list(`?filter=${filter}`)).words.find((w) => w.baseForm === baseForm)!;
const add = async (number: number) =>
  await importSubtitles(db, tokenizer, dictionary, {
    content: "1\n00:00:01,000 --> 00:00:02,000\n犬と猫と猫。\n",
    media: { title: "Test", type: "anime" },
    unit: { type: "episode", season: 1, number },
  });
const vocabulary = async (id = unitId): Promise<string[]> =>
  (await call("GET", `/api/media-units/${id}/vocabulary?mode=lemma`)).json().items.map((i: { text: string }) => i.text);

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });
  const signUp = async (username: string) =>
    cookieOf(await call("POST", "/api/auth/sign-up/email", { username, password: "geheim123" }, ""));
  admin = await signUp("marcel");
  user = await signUp("anna");
  unitId = (await add(1)).mediaUnitId;
});

describe("Wörterverwaltung", () => {
  it("ist nur für Admins", async () => {
    for (const [method, url] of [["GET", "/api/admin/words"], ["GET", "/api/admin/words/lookup?word=a&pos=NOUN"], ["PATCH", "/api/admin/words"], ["PUT", "/api/admin/words/1"]] as const) {
      expect((await call(method, url, method === "GET" ? undefined : {}, user)).statusCode).toBe(403);
      expect((await call(method, url, method === "GET" ? undefined : {}, "")).statusCode).toBe(401);
    }
  });

  it("zeigt Wörter ohne Bedeutung gesondert und durchsucht alle", async () => {
    const page = await list();
    expect(page.counts).toEqual({ attention: 1, all: 2, removed: 0 });
    expect(page.words).toMatchObject([{ baseForm: "猫", meanings: [], occurrenceCount: 2, example: { text: "犬と猫と猫。", positionStart: 2, positionEnd: 3 } }]);
    expect((await list("?filter=all&search=dog")).words.map((w) => w.baseForm)).toEqual(["犬"]);
    // Platzhalter von LIKE sind normaler Text
    expect((await list("?filter=all&search=%25")).total).toBe(0);
    expect((await call("GET", "/api/admin/words?filter=quatsch")).statusCode).toBe(400);
  });

  it("zeigt zu einem Wort abwechselnd die Stellen mit Video", async () => {
    const scene = (id: number, query = "", cookie = admin) => call("GET", `/api/admin/words/${id}/scene${query}`, undefined, cookie);
    const { id, hasScene } = await find("猫", "attention");
    expect(hasScene).toBe(false);
    expect((await scene(id)).statusCode).toBe(404);
    expect((await scene(id, "", user)).statusCode).toBe(403);

    // Die dritte Folge hat kein Video
    const second = (await add(2)).mediaUnitId;
    await add(3);
    for (const unit of [unitId, second]) {
      await db.update(mediaUnits).set({ jellyfinItemId: `item${unit}` }).where(eq(mediaUnits.id, unit)).run();
    }
    expect((await find("猫", "attention")).hasScene).toBe(true);
    let last = (await scene(id)).json();
    expect(last).toMatchObject({ text: "犬と猫と猫。", startTime: expect.any(Number) });
    for (let i = 0; i < 5; i++) {
      const next = (await scene(id, `?previous=${last.subtitleId}`)).json();
      expect([next.mediaUnitId, last.mediaUnitId].sort()).toEqual([unitId, second].sort());
      last = next;
    }
  });

  it("macht ein Wort mit eigener Bedeutung lernbar", async () => {
    const { id } = await find("猫");
    const learn = () => call("PUT", `/api/progress/lemma/${id}`, { status: "learning" });
    expect((await learn()).statusCode).toBe(422);
    expect((await call("PUT", `/api/admin/words/${id}`, { reading: " ねこ ", meanings: ["cat", " ", "cat", "kitty"] })).statusCode).toBe(204);
    expect(await find("猫")).toMatchObject({ reading: "ねこ", meanings: ["cat", "kitty"] });
    expect((await list()).counts.attention).toBe(0);
    expect((await learn()).statusCode).toBe(200);
    expect((await call("PUT", "/api/admin/words/9999", { reading: null, meanings: [] })).statusCode).toBe(404);
  });

  it("entfernt Wörter überall, auch in späteren Importen, und holt sie samt Lernstand zurück", async () => {
    expect((await call("PUT", "/api/settings", { learningMode: "lemma" })).statusCode).toBe(200);
    const { id } = await find("犬");
    await call("PUT", `/api/progress/lemma/${id}`, { status: "learning" });
    const due = async () => (await call("GET", "/api/review/next")).json();
    const before = await due();
    expect(JSON.stringify(before)).toContain("犬");

    expect((await call("PATCH", "/api/admin/words", { ids: [id], removed: true })).json()).toEqual({ changed: 1 });
    expect(await vocabulary()).toEqual(["猫"]);
    expect(await vocabulary((await add(2)).mediaUnitId)).toEqual(["猫"]);
    expect(JSON.stringify(await due())).not.toContain("犬");
    expect((await call("PUT", `/api/progress/lemma/${id}`, { status: "learning" })).statusCode).toBe(422);
    expect((await list("?filter=removed")).words).toMatchObject([{ baseForm: "犬", removed: true }]);

    await call("PATCH", "/api/admin/words", { ids: [id], removed: false });
    expect(await vocabulary()).toEqual(["犬", "猫"]);
    expect(JSON.stringify(await due())).toContain("犬");
  });

  it("schlägt Bedeutungen aus dem Wörterbuch vor", async () => {
    const lookup = (word: string) => call("GET", `/api/admin/words/lookup?pos=VERB&word=${encodeURIComponent(word)}`);
    expect((await lookup("待つ")).json()).toEqual({ reading: null, meanings: ["to wait"] });
    expect((await lookup("待てる")).statusCode).toBe(404);
  });
});
