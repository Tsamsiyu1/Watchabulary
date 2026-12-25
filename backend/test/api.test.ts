import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { createTestDb } from "./helpers/db.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";

const srt = `1
00:00:01,000 --> 00:00:03,000
昨日パンを食べました。

2
00:00:04,000 --> 00:00:06,000
パンを食べません。
`;

const dictionary: Dictionary = {
  async lookup(baseForm) {
    if (baseForm === "食べる") return { jmdictId: "1", reading: "たべる", meanings: [{ language: "eng", text: "essen" }] };
    if (baseForm === "パン") return { jmdictId: "2", reading: null, meanings: [{ language: "eng", text: "Brot" }] };
    return null;
  },
};

let app: FastifyInstance;
let tokenizer: Tokenizer;
let cookie: string;

/** Baut einen multipart/form-data-Body von Hand (ohne Zusatzpaket). */
function multipartBody(fields: Record<string, string>, file: { name: string; content: string }) {
  const boundary = "----watchabulary-test";
  const parts = Object.entries(fields).map(
    ([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  parts.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
      `Content-Type: application/x-subrip\r\n\r\n${file.content}\r\n`,
  );
  parts.push(`--${boundary}--\r\n`);
  return {
    payload: Buffer.from(parts.join(""), "utf8"),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
  const db = await createTestDb();
  app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db }) });

  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: ORIGIN },
    payload: { username: "marcel", password: "geheim123" },
  });
  cookie = cookieOf(response);
  const inject = app.inject.bind(app);
  // Alle folgenden Anfragen laufen mit dem Session-Cookie
  app.inject = ((options: string | Record<string, unknown>) => {
    const opts = typeof options === "string" ? { url: options } : options;
    return inject({ ...opts, headers: { ...(opts.headers as object), cookie } } as never);
  }) as typeof app.inject;
});

afterAll(async () => {
  await app.close();
  tokenizer.close();
});

describe("API", () => {
  let unitId: number;

  it("importiert eine hochgeladene Datei", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/import",
      ...multipartBody({ title: "Test", season: "1", episode: "2" }, { name: "a.srt", content: srt }),
    });
    expect(response.statusCode).toBe(201);
    unitId = response.json().mediaUnitId;
    expect(response.json().subtitleCount).toBe(2);
  });

  it("meldet einen doppelten Import mit 409", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/import",
      ...multipartBody({ title: "Test", season: "1", episode: "2" }, { name: "a.srt", content: srt }),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().mediaUnitId).toBe(unitId);
  });

  it("verlangt einen Titel", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/import",
      ...multipartBody({}, { name: "a.srt", content: srt }),
    });
    expect(response.statusCode).toBe(400);
  });

  it("nennt die Stellen der Wörter in einer Folge", async () => {
    const response = await app.inject(`/api/media-units/${unitId}/positions`);
    expect(response.json().learned).toMatch(/^[-0]{100}$/);
    expect((await app.inject("/api/media-units/9999/positions")).statusCode).toBe(404);
    expect((await app.inject("/api/media/9999/positions")).statusCode).toBe(404);
  });

  it("nennt das Verständnis einer Folge und fragt die nützlichsten Wörter ab", async () => {
    const response = await app.inject(`/api/media-units/${unitId}/comprehension`);
    // パン und 食べる je zweimal, 昨日 hat keine Bedeutung
    expect(response.json()).toMatchObject({ total: 4, understood: 0, percent: 0, percentWithWords: 100, words: [{ occurrenceCount: 2 }, { occurrenceCount: 2 }] });
    expect((await app.inject("/api/media-units/9999/comprehension")).statusCode).toBe(404);
    expect((await app.inject(`/api/review/counts?mediaUnitId=${unitId}`)).json()).toMatchObject({ new: 0 });
    expect((await app.inject(`/api/review/counts?mediaUnitId=${unitId}&prepare=true`)).json()).toMatchObject({ new: 2 });
    const { card } = (await app.inject(`/api/review/next?mediaUnitId=${unitId}&prepare=true`)).json();
    expect(card.text).toBe(response.json().words[0].text);
  });

  it("listet Serien mit Episoden", async () => {
    const media = (await app.inject("/api/media")).json();
    expect(media).toMatchObject([
      { title: "Test", units: [{ id: unitId, season: 1, number: 2, subtitleCount: 2 }] },
    ]);
    expect(Date.now() - Date.parse(media[0].addedAt)).toBeLessThan(60_000);
  });

  it("liefert die Vokabeln im eingestellten Modus", async () => {
    expect((await app.inject("/api/settings")).json()).toEqual({ nativeLanguage: null, learningLanguage: null, activeLanguages: ["ja", "en"], availableLanguages: ["ja"], learningMode: "form", newCardsPerDay: 20, newCardOrder: "appearance", largePlayer: false, theme: "system", themeColors: null, progressPositions: true, examTasks: ["gap", "choice", "listenWord", "listenSentence", "watchWord", "watchSentence"], newWordRounds: true, setupDone: false });

    const byForm = (await app.inject(`/api/media-units/${unitId}/vocabulary`)).json();
    expect(byForm.mode).toBe("form");
    expect(byForm.items.filter((i: { baseForm: string }) => i.baseForm === "食べる")).toHaveLength(2);

    const put = await app.inject({ method: "PUT", url: "/api/settings", payload: { learningMode: "lemma" } });
    expect(put.statusCode).toBe(200);

    const byLemma = (await app.inject(`/api/media-units/${unitId}/vocabulary`)).json();
    const taberu = byLemma.items.find((i: { text: string }) => i.text === "食べる");
    expect(taberu).toMatchObject({ kind: "lemma", reading: "たべる", meanings: ["essen"], occurrenceCount: 2 });

    const bad = await app.inject({ method: "PUT", url: "/api/settings", payload: { learningMode: "x" } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardOrder: "random" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardOrder: "common" } })).json()).toMatchObject({ newCardOrder: "common" });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { largePlayer: 1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { progressPositions: 0 } })).statusCode).toBe(400);
    for (const examTasks of [[], ["essay"], "gap"]) expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { examTasks } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { examTasks: ["choice"] } })).json()).toMatchObject({ examTasks: ["choice"] });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newWordRounds: 1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newWordRounds: false } })).json()).toMatchObject({ newWordRounds: false });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { setupDone: "yes" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { setupDone: true } })).json()).toMatchObject({ setupDone: true });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { progressPositions: false } })).json()).toMatchObject({ progressPositions: false });
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { largePlayer: true } })).json()).toMatchObject({ newCardOrder: "common", largePlayer: true });
  });

  it("speichert Darstellung und eigene Farben", async () => {
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/settings", payload });
    const themeColors = { background: "#102030", accent: "#ffcc00" };

    expect((await put({ theme: "custom", themeColors })).json()).toMatchObject({ theme: "custom", themeColors });
    // Eigene Farben bleiben für später erhalten
    expect((await put({ theme: "dark" })).json()).toMatchObject({ theme: "dark", themeColors });

    expect((await put({ theme: "pink" })).statusCode).toBe(400);
    for (const bad of [null, "#102030", { background: "#102030" }, { background: "red", accent: "#ffcc00" }, { background: "#102030;x", accent: "#ffcc00" }]) {
      expect((await put({ themeColors: bad })).statusCode).toBe(400);
    }
    expect((await app.inject("/api/settings")).json()).toMatchObject({ theme: "dark", themeColors });
  });

  it("liefert Vorkommen mit Satz und Zeit, und Kontext", async () => {
    const { items } = (await app.inject(`/api/media-units/${unitId}/vocabulary?mode=lemma`)).json();
    const taberu = items.find((i: { text: string }) => i.text === "食べる");

    const occurrences = (
      await app.inject(`/api/media-units/${unitId}/vocabulary/lemma/${taberu.id}/occurrences`)
    ).json();
    expect(occurrences.map((o: { surface: string; startTime: number }) => [o.surface, o.startTime])).toEqual([
      ["食べました", 1000],
      ["食べません", 4000],
    ]);
    const first = occurrences[0];
    expect(first.text.slice(first.positionStart, first.positionEnd)).toBe("食べました");

    const context = (await app.inject(`/api/subtitles/${first.subtitleId}/context`)).json();
    expect(context).toHaveLength(2);
  });

  it("speichert den Lernstand", async () => {
    const { items } = (await app.inject(`/api/media-units/${unitId}/vocabulary?mode=lemma`)).json();
    const taberu = items.find((i: { text: string }) => i.text === "食べる");

    for (const status of ["known", "learning"]) {
      const response = await app.inject({
        method: "PUT",
        url: `/api/progress/lemma/${taberu.id}`,
        payload: { status },
      });
      expect(response.statusCode).toBe(200);
    }

    const after = (await app.inject(`/api/media-units/${unitId}/vocabulary?mode=lemma`)).json();
    expect(after.items.find((i: { text: string }) => i.text === "食べる").status).toBe("learning");
  });

  it("lässt Wörter ohne Bedeutung nicht lernen", async () => {
    const { items } = (await app.inject(`/api/media-units/${unitId}/vocabulary?mode=lemma`)).json();
    const unknown = items.find((i: { meanings: string[] }) => i.meanings.length === 0);
    const set = (status: string) => app.inject({ method: "PUT", url: `/api/progress/lemma/${unknown.id}`, payload: { status } });
    expect((await set("learning")).statusCode).toBe(422);
    expect((await set("known")).statusCode).toBe(200);
    await set("new");
  });

  it("lernt eine Episode im Vokabeltrainer", async () => {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { learningMode: "lemma", newCardsPerDay: 5 } });
    const deck = await app.inject({ method: "PUT", url: `/api/media-units/${unitId}/study` });
    expect(deck.json().added).toBeGreaterThan(0);

    const next = (await app.inject(`/api/review/next?mediaUnitId=${unitId}`)).json();
    const [example] = next.card.examples;
    expect(example.furigana).toContainEqual({ start: example.text.indexOf("食べ"), end: example.text.indexOf("食べ") + 2, reading: "たべ" });
    expect(next.counts.new).toBeGreaterThan(0);
    expect(next.card).toMatchObject({ kind: "lemma", state: "new" });

    expect((await app.inject({ method: "POST", url: "/api/review/extra", payload: { count: "5" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/review/extra", payload: { count: 5 } })).statusCode).toBe(204);

    const bad = await app.inject({ method: "POST", url: `/api/review/${next.card.progressId}`, payload: { rating: "super" } });
    expect(bad.statusCode).toBe(400);
    const answered = await app.inject({ method: "POST", url: `/api/review/${next.card.progressId}`, payload: { rating: "good" } });
    expect(answered.json().progressId).toBe(next.card.progressId);
    expect(["learning", "review"]).toContain(answered.json().state);

    const stats = (await app.inject("/api/stats?timeZone=Europe/Berlin")).json();
    expect(stats).toMatchObject({ streak: { current: 1, today: true }, totalReviews: 1 });
    expect((await app.inject("/api/stats?timeZone=Nowhere")).statusCode).toBe(400);

    const counts = (await app.inject(`/api/review/counts?mediaUnitId=${unitId}`)).json();
    expect(counts.new).toBe(next.counts.new - 1);
    expect((await app.inject({ method: "PUT", url: "/api/settings", payload: { newCardsPerDay: -1 } })).statusCode).toBe(400);
  });

  it("nimmt eine ganze Staffel zum Lernen auf", async () => {
    const { mediaId } = (await app.inject(`/api/media-units/${unitId}`)).json();
    const seasons = (await app.inject(`/api/media/${mediaId}`)).json().seasons;
    expect(seasons).toEqual([{ season: 1, studying: null, progress: expect.objectContaining({ new: 0 }) }]);

    const add = (url: string) => app.inject({ method: "PUT", url });
    expect((await add(`/api/media/${mediaId}/study?season=1`)).json()).toEqual({ added: 0 });
    const after = (await app.inject(`/api/media/${mediaId}`)).json();
    expect([after.studying, after.seasons[0].studying, after.units[0].studying]).toEqual(["some", "season", "season"]);
    expect((await app.inject("/api/media")).json()[0]).toMatchObject({ studying: "some", units: [{ studying: "season" }] });
    for (const url of [`/api/media/${mediaId}/study?season=7`, `/api/media/${mediaId}/study?season=x`, "/api/media/999/study", "/api/media-units/999/study"]) {
      expect((await add(url)).statusCode).toBe(404);
    }
    const counts = async (query: string) => (await app.inject(`/api/review/counts?mediaId=${mediaId}${query}`)).json();
    expect((await counts("&season=1")).new).toBeGreaterThan(0);
    expect((await counts("&season=none")).new).toBe(0);
  });

  it("tauscht Untertitel aus und behält Episode und Lernstand", async () => {
    const replace = (content: string, id = unitId) =>
      app.inject({ method: "PUT", url: `/api/media-units/${id}/subtitles`, ...multipartBody({}, { name: "b.srt", content }) });
    const line = (text: string) => `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`;
    const unit = async () => (await app.inject(`/api/media-units/${unitId}`)).json();
    const before = await unit();

    // Eine Datei ohne Japanisch lässt die alten Untertitel stehen
    expect((await replace(line("Hello"))).statusCode).toBe(422);
    expect((await unit()).subtitleCount).toBe(before.subtitleCount);
    expect((await replace(line("猫"), 999)).statusCode).toBe(404);

    const response = await replace(line("パンを食べました。"));
    expect(response.json()).toMatchObject({ mediaUnitId: unitId, subtitleCount: 1 });
    expect(await unit()).toMatchObject({ subtitleCount: 1, number: before.number, mediaId: before.mediaId });
    const { items } = (await app.inject(`/api/media-units/${unitId}/vocabulary?mode=lemma`)).json();
    expect(items.find((i: { text: string }) => i.text === "食べる").status).not.toBe("new");
  });

  it("löscht eine Episode und mit der letzten auch die Serie", async () => {
    expect((await app.inject("/api/media")).json()).toHaveLength(1);
    expect((await app.inject({ method: "DELETE", url: `/api/media-units/${unitId}` })).statusCode).toBe(204);
    expect((await app.inject(`/api/media-units/${unitId}`)).statusCode).toBe(404);
    expect((await app.inject("/api/media")).json()).toEqual([]);
    // Karten bleiben erhalten, auch wenn ihr Wort gerade nirgends vorkommt
    expect((await app.inject("/api/review/next")).statusCode).toBe(200);
  });
});
