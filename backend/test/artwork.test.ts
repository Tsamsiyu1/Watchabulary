import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { createTmdbClient, type TmdbClient } from "../src/artwork/tmdb.js";
import { refreshTmdbArtwork } from "../src/artwork/artwork.js";
import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { getMedia } from "../src/media/media.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createFakeJellyfin, EPISODE_ID, SERIES_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

/** Kennt jedes Wort, sonst gäbe es nichts zu lernen */
const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;

const fakeTmdb: TmdbClient = {
  async search(type, query) {
    if (type === "tv" && query === "Detektiv Conan") return { id: 30983, title: "Detektiv Conan", posterPath: "/conan.jpg" };
    if (type === "movie" && query === "Totoro") return { id: 8392, title: "Mein Nachbar Totoro", posterPath: "/totoro.jpg" };
    return null;
  },
  async details(type, id) {
    return id === 1 ? { id: 1, title: "Korrektur", posterPath: "/richtig.jpg" } : null;
  },
  async season(_tvId, season) {
    return season === 1 ? { posterPath: "/s1.jpg", episodes: [{ number: 1, stillPath: "/e1.jpg" }] } : null;
  },
  async ratings() {
    return [];
  },
};

const srt = "1\n00:00:01,000 --> 00:00:02,000\n猫を見ました。\n";

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());
beforeEach(async () => {
  db = await createTestDb();
});

const add = async (title: string, number: number | null) =>
  await importSubtitles(db, tokenizer, null, {
    content: srt,
    media: { title, type: number === null ? "movie" : "anime" },
    unit: { type: number === null ? "movie" : "episode", season: number === null ? null : 1, number },
  });

describe("TMDB-Bilder", () => {
  it("findet Serie, Staffelposter und Standbilder", async () => {
    const { mediaId } = await add("Detektiv Conan", 1);
    await add("Detektiv Conan", 2);
    expect(await refreshTmdbArtwork(db, fakeTmdb, mediaId)).toBe(true);

    const entry = (await getMedia(db, mediaId))!;
    expect(entry).toMatchObject({ tmdbType: "tv", tmdbId: 30983 });
    expect(entry.artwork.posterUrl).toBe("https://image.tmdb.org/t/p/w342/conan.jpg");
    expect(entry.units[0].artwork).toEqual({
      thumbUrl: "https://image.tmdb.org/t/p/w300/e1.jpg",
      seasonPosterUrl: "https://image.tmdb.org/t/p/w342/s1.jpg",
    });
    expect(entry.units[1].artwork.thumbUrl).toBeNull();
  });

  it("erkennt Filme und lässt sich mit einer TMDB-ID korrigieren", async () => {
    const { mediaId } = await add("Totoro", null);
    await refreshTmdbArtwork(db, fakeTmdb, mediaId);
    expect(await getMedia(db, mediaId)).toMatchObject({ tmdbType: "movie", tmdbId: 8392 });

    await refreshTmdbArtwork(db, fakeTmdb, mediaId, { tmdbId: 1, type: "movie" });
    expect((await getMedia(db, mediaId))!.artwork.posterUrl).toContain("/richtig.jpg");
    expect(await refreshTmdbArtwork(db, fakeTmdb, (await add("Unbekannt", 1)).mediaId)).toBe(false);
  });

  it("schickt v3-Keys als Parameter und v4-Tokens als Header", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ results: [{ id: 5, name: "X", poster_path: "/x.jpg" }] }));
    }) as typeof globalThis.fetch;

    await createTmdbClient("a".repeat(32), { fetch }).search("tv", "名探偵コナン");
    expect(calls[0].url).toContain("api_key=");
    expect(calls[0].url).toContain("/search/tv?");

    await createTmdbClient("eyJ" + "x".repeat(100), { fetch }).search("movie", "Totoro");
    expect(calls[1].url).not.toContain("api_key");
    expect((calls[1].init.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
  });
});

describe("Jellyfin-Bilder", () => {
  let app: FastifyInstance;
  it("übernimmt Serie und Staffel beim Import aus Jellyfin", async () => {
    const fake = createFakeJellyfin();
    app = await buildApp({ db, tokenizer, dictionary, auth: testAuth({ db, jellyfin: fake.client }), jellyfin: fake.client, jellyfinSession: SHARED_SESSION });
    const headers = { origin: ORIGIN };
    const cookie = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers, payload: { username: "marcel", password: "geheim123" } }),
    );
    const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload, headers: { ...headers, cookie } });
    const { mediaId } = (await post("/api/jellyfin/import", { itemId: EPISODE_ID })).json();

    const entry = (await app.inject({ url: `/api/media/${mediaId}`, headers: { cookie } })).json();
    expect(entry.artwork).toEqual({
      posterUrl: `/api/jellyfin/items/${SERIES_ID}/image`,
      backdropUrl: `/api/jellyfin/items/${SERIES_ID}/image?type=Backdrop`,
    });
    expect(entry.units[0].artwork).toEqual({
      thumbUrl: `/api/jellyfin/items/${EPISODE_ID}/image`,
      seasonPosterUrl: `/api/jellyfin/items/${"e".repeat(32)}/image`,
    });
    expect(entry.progress.total).toBeGreaterThan(0);
    expect((await app.inject({ url: "/api/features", headers: { cookie } })).json()).toEqual({ tmdb: false, jellyfin: true, dictionary: "ready", translation: false, bookorbit: false });
    await app.close();
  });
});
