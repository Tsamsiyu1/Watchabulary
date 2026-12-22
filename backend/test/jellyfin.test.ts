import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createJellyfinClient, type JellyfinSession } from "../src/jellyfin/client.js";
import { createFakeJellyfin, EPISODE_ID, REMOTE_SUBTITLE, REMOTE_SUBTITLE_ENGLISH, SERIES_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let fake: ReturnType<typeof createFakeJellyfin>;
let cookie: string;
let shared: JellyfinSession | null;

const get = (url: string) => app.inject({ url, headers: { cookie } });
const post = (url: string, payload: object) =>
  app.inject({ method: "POST", url, payload, headers: { cookie, origin: ORIGIN } });

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  fake = createFakeJellyfin();
  shared = null;
  app = await buildApp({
    db,
    tokenizer,
    dictionary: null,
    auth: testAuth({ db, jellyfin: fake.client }),
    jellyfin: fake.client,
    get jellyfinSession() {
      return shared;
    },
  });
  cookie = cookieOf(
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { username: "marcel", password: "geheim123" },
    }),
  );
});

const link = () => (shared = SHARED_SESSION);

describe("Jellyfin-Bibliothek", () => {
  it("verlangt das gemeinsame Jellyfin-Konto", async () => {
    expect((await get("/api/jellyfin/library")).statusCode).toBe(403);
    link();
    expect((await get("/api/jellyfin/library?search=Conan")).json()).toMatchObject([{ id: SERIES_ID, type: "Series" }]);
  });

  it("importiert Untertitel einer Folge und verknüpft das Video", async () => {
    link();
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
    link();
    expect((await post("/api/jellyfin/import", { itemId: EPISODE_ID, subtitleIndex: 4 })).statusCode).toBe(400);
    expect((await post("/api/jellyfin/import", { itemId: "d".repeat(32) })).statusCode).toBe(404);
    expect((await post("/api/jellyfin/import", { itemId: "../etc" })).statusCode).toBe(400);
  });
});

describe("Untertitelsuche", () => {
  it("findet Untertitel im Netz und importiert den gewählten", async () => {
    link();
    const found = (await get(`/api/jellyfin/items/${EPISODE_ID}/subtitle-search`)).json();
    expect(found).toMatchObject({ results: [{ id: REMOTE_SUBTITLE, provider: "Open Subtitles" }], providers: null, configured: true });

    const none = (await get(`/api/jellyfin/items/${"d".repeat(32)}/subtitle-search`)).json();
    expect(none).toEqual({ results: [], providers: ["Open Subtitles"], configured: true });

    const imported = await post("/api/jellyfin/import", { itemId: EPISODE_ID, remoteSubtitleId: REMOTE_SUBTITLE });
    expect(imported.statusCode).toBe(201);
    const unit = await get(`/api/media-units/${imported.json().mediaUnitId}`);
    expect(unit.json()).toMatchObject({ season: 1, number: 3, jellyfinItemId: EPISODE_ID });
  });

  it("lehnt Untertitel ohne Japanisch und ungültige IDs ab", async () => {
    link();
    const wrong = await post("/api/jellyfin/import", { itemId: EPISODE_ID, remoteSubtitleId: REMOTE_SUBTITLE_ENGLISH });
    expect(wrong.statusCode).toBe(422);
    for (const remoteSubtitleId of ["", "..", "../System/Info", null]) {
      expect((await post("/api/jellyfin/import", { itemId: EPISODE_ID, remoteSubtitleId })).statusCode).toBe(400);
    }
    expect((await get("/api/media")).json()).toEqual([]);
  });

  const session = { userId: "u", accessToken: "t" };
  const clientWith = (respond: (path: string) => Response) =>
    createJellyfinClient("https://jellyfin.test", {
      fetch: (async (url: string) => respond(new URL(url).pathname)) as unknown as typeof fetch,
    });

  it("fragt Jellyfin nach japanischen Untertiteln und sortiert Unbrauchbares ans Ende", async () => {
    let path = "";
    const client = clientWith((p) => {
      path = p;
      return Response.json([
        { Id: "x_1", Name: "KI", AiTranslated: true },
        { Id: "x_2", Name: "Teile", Forced: true },
        { Id: "x_3", Name: "Gut", ProviderName: "Open Subtitles", DownloadCount: 5, IsHashMatch: true },
      ]);
    });
    const found = await client.searchSubtitles(session, EPISODE_ID);
    expect(path).toBe(`/Items/${EPISODE_ID}/RemoteSearch/Subtitles/jpn`);
    expect(found.map((s) => s.name)).toEqual(["Gut", "KI", "Teile"]);
    expect(found[0]).toMatchObject({ hashMatch: true, downloads: 5, machineTranslated: false });
  });

  it("erkennt japanische Spuren auch als ja-JP, am Titel oder ohne Sprachangabe", async () => {
    const stream = (Index: number, rest: object) => ({ Index, Type: "Subtitle", Codec: "subrip", IsExternal: true, ...rest });
    const client = clientWith(() =>
      Response.json({
        MediaSources: [
          {
            Id: "v",
            MediaStreams: [
              stream(1, { Language: "ger" }),
              stream(2, { DisplayTitle: "Undefined - SUBRIP - External" }),
              stream(3, { Language: "ja-JP" }),
              stream(4, { Language: "jpn" }),
              stream(5, { Language: "und", Title: "Japanese" }),
              stream(6, { Language: "jav" }),
            ],
          },
        ],
      }),
    );
    const [source] = await client.mediaSources(session, EPISODE_ID);
    const byIndex = Object.fromEntries(source.subtitles.map((t) => [t.index, t.japanese]));
    expect(byIndex).toEqual({ 1: false, 2: null, 3: true, 4: true, 5: true, 6: false });
    expect(source.subtitles.slice(0, 3).every((t) => t.japanese)).toBe(true);
  });

  it("nennt die Untertitel-Plugins, falls das Konto sie sehen darf", async () => {
    const ok = clientWith(() => Response.json({ SubtitleFetchers: [{ Name: "Open Subtitles" }] }));
    expect(await ok.subtitleProviders(session)).toEqual(["Open Subtitles"]);
    expect(await clientWith(() => new Response("", { status: 403 })).subtitleProviders(session)).toBeNull();
  });

  it("liest auch Shift_JIS und UTF-16", async () => {
    const shiftJis = Uint8Array.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("日本語", "utf16le")]);
    for (const bytes of [shiftJis, new Uint8Array(utf16), new TextEncoder().encode("日本語")]) {
      expect(await clientWith(() => new Response(bytes)).remoteSubtitle(session, REMOTE_SUBTITLE)).toBe("日本語");
    }
  });

  it("erklärt fehlende Rechte und Fehler beim Laden", async () => {
    const forbidden = clientWith(() => new Response("", { status: 403 }));
    await expect(forbidden.searchSubtitles(session, EPISODE_ID)).rejects.toThrow(/subtitle management/);
    const failed = clientWith(() => new Response("", { status: 500 }));
    await expect(failed.remoteSubtitle(session, REMOTE_SUBTITLE)).rejects.toThrow(/daily limit/);
  });
});

describe("Video-Proxy", () => {
  it("reicht HLS durch und hält das Token auf dem Server", async () => {
    link();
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

  it("beendet die Umwandlung in Jellyfin nach der Wiedergabe", async () => {
    link();
    const id = "0123456789abcdef0123456789abcdef";
    await get(`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8?playSessionId=${id}`);
    const started = new URLSearchParams(fake.rawCalls.at(-1)!.path.split("?")[1]);
    expect(started.get("PlaySessionId")).toBe(id);

    const stop = (value: string) => app.inject({ method: "DELETE", url: `/api/jellyfin/playback/${value}`, headers: { cookie, origin: ORIGIN } });
    expect((await stop(id)).statusCode).toBe(204);
    const call = fake.rawCalls.at(-1)!;
    expect(call).toMatchObject({ method: "DELETE", token: "token-anna" });
    const stopped = new URLSearchParams(call.path.split("?")[1]);
    expect(call.path).toMatch(/^\/Videos\/ActiveEncodings\?/);
    expect([stopped.get("playSessionId"), stopped.get("deviceId")]).toEqual([id, started.get("DeviceId")]);

    // Fremdes landet nicht in der Anfrage an Jellyfin
    expect((await stop("x")).statusCode).toBe(400);
    await get(`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8?playSessionId=x`);
    expect(fake.rawCalls.at(-1)!.path).not.toContain("PlaySessionId=x");
  });

  it("zeigt Nutzern ohne Admin-Rechte nur importierte Videos", async () => {
    link();
    const admin = cookie;
    const user = cookieOf(
      await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { username: "berta", password: "geheim123" },
      }),
    );
    const paths = [`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8`, `/api/jellyfin/items/${EPISODE_ID}/sources`];
    cookie = user;
    for (const path of paths) expect((await get(path)).statusCode).toBe(404);
    expect(fake.rawCalls).toEqual([]);
    expect((await get("/api/jellyfin/library")).statusCode).toBe(403);
    expect((await get(`/api/jellyfin/series/${SERIES_ID}/episodes`)).statusCode).toBe(403);

    cookie = admin;
    await post("/api/jellyfin/import", { itemId: EPISODE_ID });
    cookie = user;
    for (const path of paths) expect((await get(path)).statusCode).toBe(200);
  });

  it("braucht eine Anmeldung", async () => {
    const response = await app.inject(`/api/jellyfin/videos/${EPISODE_ID}/master.m3u8`);
    expect(response.statusCode).toBe(401);
  });
});
