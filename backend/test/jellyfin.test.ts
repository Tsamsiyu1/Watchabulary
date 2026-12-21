import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDb, runMigrations, type Db } from "../src/db/index.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createFakeJellyfin, EPISODE_ID, SERIES_ID } from "./helpers/fake-jellyfin.js";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let fake: ReturnType<typeof createFakeJellyfin>;
let cookie: string;

const get = (url: string) => app.inject({ url, headers: { cookie } });
const post = (url: string, payload: object) =>
  app.inject({ method: "POST", url, payload, headers: { cookie, origin: ORIGIN } });

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = createDb(":memory:");
  runMigrations(db);
  fake = createFakeJellyfin();
  app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db, jellyfin: fake.client }), jellyfin: fake.client });
  cookie = cookieOf(
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { username: "marcel", password: "geheim123" },
    }),
  );
});

const link = () => post("/api/auth/jellyfin/link", { username: "anna", password: "jellypass" });

describe("Jellyfin-Bibliothek", () => {
  it("verlangt eine Jellyfin-Verknüpfung", async () => {
    expect((await get("/api/jellyfin/library")).statusCode).toBe(403);
    await link();
    expect((await get("/api/jellyfin/library?search=Conan")).json()).toMatchObject([{ id: SERIES_ID, type: "Series" }]);
  });

  it("importiert Untertitel einer Folge und verknüpft das Video", async () => {
    await link();
    const episodes = (await get(`/api/jellyfin/series/${SERIES_ID}/episodes`)).json();
    expect(episodes).toMatchObject([{ id: EPISODE_ID, season: 1, episode: 3, mediaUnitId: null }]);

    const sources = (await get(`/api/jellyfin/items/${EPISODE_ID}/sources`)).json();
    expect(sources[0].subtitles[0]).toMatchObject({ index: 3, language: "jpn", textBased: true });

    const imported = await post("/api/jellyfin/import", { itemId: EPISODE_ID, mediaSourceId: EPISODE_ID, subtitleIndex: 3 });
    expect(imported.statusCode).toBe(201);
    const { mediaUnitId, subtitleCount } = imported.json();
    expect(subtitleCount).toBe(1);

    const unit = (await get(`/api/media-units/${mediaUnitId}`)).json();
    expect(unit).toMatchObject({ mediaTitle: "Detektiv Conan", season: 1, number: 3, title: "Der Fall", jellyfinItemId: EPISODE_ID });
    expect((await get(`/api/jellyfin/series/${SERIES_ID}/episodes`)).json()[0].mediaUnitId).toBe(mediaUnitId);

    // Zweiter Import ohne replace: Konflikt, mit replace: neu
    expect((await post("/api/jellyfin/import", { itemId: EPISODE_ID })).statusCode).toBe(409);
    const again = await post("/api/jellyfin/import", { itemId: EPISODE_ID, replace: true });
    expect(again.statusCode).toBe(201);
    expect((await get(`/api/media-units/${again.json().mediaUnitId}`)).json().jellyfinItemId).toBe(EPISODE_ID);
  });

  it("lehnt Bild-Untertitel und unbekannte Folgen ab", async () => {
    await link();
    expect((await post("/api/jellyfin/import", { itemId: EPISODE_ID, subtitleIndex: 4 })).statusCode).toBe(400);
    expect((await post("/api/jellyfin/import", { itemId: "d".repeat(32) })).statusCode).toBe(404);
    expect((await post("/api/jellyfin/import", { itemId: "../etc" })).statusCode).toBe(400);
  });
});

describe("Video-Proxy", () => {
  it("reicht HLS durch und hält das Token auf dem Server", async () => {
    await link();
    const master = await get(`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8?mediaSourceId=${EPISODE_ID}&audioStreamIndex=1&api_key=boese`);
    expect(master.statusCode).toBe(200);
    expect(master.body).toContain("main.m3u8");
    expect(master.headers["content-type"]).toContain("mpegURL");

    const call = fake.rawCalls.at(-1)!;
    expect(call.token).toBe("token-anna");
    expect(call.path).toMatch(new RegExp(`^/Videos/${EPISODE_ID}/master\\.m3u8\\?`));
    const query = new URLSearchParams(call.path.split("?")[1]);
    expect(query.get("AudioStreamIndex")).toBe("1");
    expect(query.get("VideoCodec")).toBe("h264");
    expect(query.has("api_key")).toBe(false);

    expect((await get(`/api/jellyfin/videos/${EPISODE_ID}/hls1/main/0.ts?x=1`)).body).toBe("segment");
    expect((await get(`/api/jellyfin/videos/${EPISODE_ID}/..%2F..%2FSystem%2FInfo`)).statusCode).toBe(400);
    expect((await get(`/api/jellyfin/videos/${EPISODE_ID}/stream.mkv`)).statusCode).toBe(400);
  });

  it("braucht eine Anmeldung", async () => {
    const response = await app.inject(`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8`);
    expect(response.statusCode).toBe(401);
  });
});
