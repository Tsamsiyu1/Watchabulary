import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createJimakuClient } from "../src/subtitle-providers/jimaku.js";
import { createOpenSubtitlesClient } from "../src/subtitle-providers/opensubtitles.js";
import type { SubtitleQuery } from "../src/subtitle-providers/provider.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createFakeJellyfin, EPISODE_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: Record<string, unknown> | null;
}

/** Attrappe der OpenSubtitles-API, `respond` darf einzelne Antworten ersetzen. */
function fakeApi(respond: (call: Call, calls: Call[]) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  const doFetch = (async (input: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(input),
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    const custom = respond(call, calls);
    if (custom) return custom;
    const { pathname } = call.url;
    if (pathname.endsWith("/login")) return Response.json({ token: "jwt", base_url: "vip-api.opensubtitles.com" });
    if (pathname.endsWith("/download")) return Response.json({ link: "https://www.opensubtitles.com/download/x.srt", remaining: 4 });
    if (pathname.endsWith("/subtitles")) return Response.json({ data: [subtitle(11, 1, 3)] });
    return new Response("1\n00:00:01,000 --> 00:00:03,000\n犬が走りました。\n");
  }) as unknown as typeof fetch;
  return { calls, fetch: doFetch };
}

const subtitle = (fileId: number, season: number, episode: number, files = 1) => ({
  attributes: {
    release: `Conan.S0${season}E0${episode}`,
    download_count: 7,
    feature_details: { parent_title: "Case Closed", season_number: season, episode_number: episode },
    files: Array.from({ length: files }, (_, i) => ({ file_id: fileId + i, file_name: "x.srt" })),
  },
});

const query: SubtitleQuery = {
  language: "ja",
  type: "episode",
  title: "Detektiv Conan",
  imdbId: "tt0131179",
  tmdbId: "30983",
  anilistId: null,
  originalTitle: "名探偵コナン",
  year: null,
  season: 1,
  episode: 3,
};

describe("OpenSubtitles-Client", () => {
  it("sucht mit der ID der Serie, Staffel und Folge", async () => {
    const api = fakeApi();
    const found = await createOpenSubtitlesClient({ apiKey: "key", fetch: api.fetch }).search(query);
    expect(found).toMatchObject([{ id: "os_11", name: "Conan.S01E03", title: "Case Closed", downloads: 7 }]);
    expect(api.calls).toHaveLength(1);
    // Sortiert, ohne führende Nullen
    expect(api.calls[0].url.search).toBe("?episode_number=3&languages=ja&parent_imdb_id=131179&season_number=1");
    expect(api.calls[0].headers.get("api-key")).toBe("key");
  });

  it("sucht sonst über den Titel und verwirft falsche Folgen", async () => {
    const api = fakeApi(({ url }) => {
      if (!url.pathname.endsWith("/subtitles")) return undefined;
      const data = url.searchParams.has("query") ? [subtitle(1, 1, 4), subtitle(2, 1, 3, 2), subtitle(5, 1, 3)] : [];
      return Response.json({ data });
    });
    const found = await createOpenSubtitlesClient({ apiKey: "key", fetch: api.fetch }).search(query);
    expect(found.map((s) => s.id)).toEqual(["os_5"]);
    expect(api.calls).toHaveLength(3);
    expect(api.calls[2].url.searchParams.get("query")).toBe("detektiv conan");
  });

  it("lädt ohne Konto und meldet sich mit Konto nur einmal an", async () => {
    const anonymous = fakeApi();
    expect(await createOpenSubtitlesClient({ apiKey: "key", fetch: anonymous.fetch }).download("os_11", "ja")).toContain("犬が");
    expect(anonymous.calls.map((c) => c.url.pathname)).toEqual(["/api/v1/download", "/download/x.srt"]);
    expect(anonymous.calls[0].body).toEqual({ file_id: 11 });
    // Der Schlüssel geht nur an die API, nicht an den Dateiserver
    expect(anonymous.calls[1].headers.has("api-key")).toBe(false);

    const api = fakeApi();
    const client = createOpenSubtitlesClient({ apiKey: "key", username: "u", password: "p", fetch: api.fetch });
    await client.download("os_11", "ja");
    await client.download("os_12", "ja");
    expect(api.calls.filter((c) => c.url.pathname.endsWith("/login"))).toHaveLength(1);
    const download = api.calls.find((c) => c.url.pathname.endsWith("/download"))!;
    expect(download.url.host).toBe("vip-api.opensubtitles.com");
    expect(download.headers.get("authorization")).toBe("Bearer jwt");
  });

  it("erneuert ein abgelaufenes Token, wiederholt aber keine falsche Anmeldung", async () => {
    let expired = true;
    const api = fakeApi(({ url }) => {
      if (!url.pathname.endsWith("/v1/download") || !expired) return undefined;
      expired = false;
      return new Response("", { status: 401 });
    });
    const account = { apiKey: "key", username: "u", password: "p" };
    expect(await createOpenSubtitlesClient({ ...account, fetch: api.fetch }).download("os_11", "ja")).toContain("犬が");

    const wrong = fakeApi(({ url }) => (url.pathname.endsWith("/login") ? new Response("", { status: 401 }) : undefined));
    const client = createOpenSubtitlesClient({ ...account, fetch: wrong.fetch });
    await expect(client.download("os_11", "ja")).rejects.toThrow(/username or password/);
    await expect(client.download("os_11", "ja")).rejects.toThrow(/username or password/);
    expect(wrong.calls).toHaveLength(1);
  });

  it("erklärt Limit und ungültige Antworten", async () => {
    const limited = fakeApi(() => Response.json({ reset_time: "07 hours" }, { status: 406 }));
    await expect(createOpenSubtitlesClient({ apiKey: "key", fetch: limited.fetch }).download("os_1", "ja")).rejects.toThrow(
      /limit is reached \(resets in 07 hours\).*account/,
    );
    const foreign = fakeApi(() => Response.json({ link: "http://127.0.0.1/geheim" }));
    await expect(createOpenSubtitlesClient({ apiKey: "key", fetch: foreign.fetch }).download("os_1", "ja")).rejects.toThrow(/Unexpected/);
    expect(foreign.calls).toHaveLength(1);
  });
});

describe("Jimaku-Client", () => {
  const file = (name: string, size = 100) => ({ name, size, url: `https://jimaku.cc/entry/7/download/${encodeURIComponent(name)}` });

  /** Eintrag 7 ist nur über den japanischen Titel zu finden. */
  const jimaku = (respond?: Parameters<typeof fakeApi>[0]) =>
    fakeApi((call, calls) => {
      const custom = respond?.(call, calls);
      if (custom) return custom;
      const { pathname, searchParams } = call.url;
      if (pathname === "/api/entries/search") {
        return Response.json(searchParams.get("query") === "名探偵コナン" ? [{ id: 7, name: "Meitantei Conan" }] : []);
      }
      if (pathname === "/api/entries/7/files") {
        return Response.json([file("コナン 003.ass"), file("コナン 003.srt"), file("alles.zip"), file("riesig.srt", 99_000_000)]);
      }
      return undefined;
    });

  it("sucht erst mit der TMDB-ID, dann mit dem Originaltitel", async () => {
    const api = jimaku();
    const found = await createJimakuClient({ apiKey: "key", fetch: api.fetch }).search(query);
    expect(found.map((s) => s.id)).toEqual(["jm_7_コナン 003.ass", "jm_7_コナン 003.srt"]);
    expect(found[0]).toMatchObject({ title: "Meitantei Conan", provider: "Jimaku" });
    expect(api.calls.map((c) => c.url.searchParams.toString())).toEqual([
      "tmdb_id=tv%3A30983&anime=true",
      expect.stringMatching(/^query=.*&anime=true$/),
      "episode=3",
    ]);
    expect(api.calls[0].headers.get("authorization")).toBe("key");
  });

  it("nimmt die AniList-ID der Serie nur für die erste Staffel", async () => {
    for (const [season, used] of [[1, true], [2, false]] as const) {
      const api = jimaku();
      await createJimakuClient({ apiKey: "key", fetch: api.fetch }).search({ ...query, anilistId: "235", season });
      expect(api.calls.some((c) => c.url.searchParams.has("anilist_id"))).toBe(used);
    }
  });

  it("begrenzt die Anfragen, wenn viele Einträge passen", async () => {
    const api = fakeApi(({ url }) =>
      Response.json(url.pathname.endsWith("/search") ? Array.from({ length: 50 }, (_, id) => ({ id, name: "x" })) : []),
    );
    expect(await createJimakuClient({ apiKey: "key", fetch: api.fetch }).search(query)).toEqual([]);
    expect(api.calls.filter((c) => c.url.pathname.endsWith("/files"))).toHaveLength(6);
  });

  it("lädt nur Dateien von Jimaku und schickt den Schlüssel nicht mit", async () => {
    const api = jimaku();
    const client = createJimakuClient({ apiKey: "key", fetch: api.fetch });
    expect(client.owns("jm_7_コナン 003.srt")).toBe(true);
    expect(await client.download("jm_7_コナン 003.srt", "ja")).toContain("犬が");
    expect(api.calls.at(-1)!.headers.has("authorization")).toBe(false);
    await expect(client.download("jm_7_fehlt.srt", "ja")).rejects.toThrow(/no longer available/);

    const foreign = jimaku(({ url }) =>
      url.pathname.endsWith("/files") ? Response.json([{ ...file("x.srt"), url: "http://127.0.0.1/geheim" }]) : undefined,
    );
    await expect(createJimakuClient({ apiKey: "key", fetch: foreign.fetch }).download("jm_7_x.srt", "ja")).rejects.toThrow(/Unexpected/);
    expect(foreign.calls).toHaveLength(1);
  });

  it("erklärt falschen Schlüssel und Limit", async () => {
    for (const [status, message] of [[401, /rejected the API key/], [429, /Too many requests/]] as const) {
      const api = fakeApi(() => new Response("", { status }));
      await expect(createJimakuClient({ apiKey: "key", fetch: api.fetch }).search(query)).rejects.toThrow(message);
    }
  });
});

describe("Suche beim Import", () => {
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let api: ReturnType<typeof fakeApi>;

  const send = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });

  async function setup(respond?: Parameters<typeof fakeApi>[0]) {
    db = await createTestDb();
    const { client: jellyfin } = createFakeJellyfin();
    api = fakeApi(respond);
    const subtitleProviders = [createOpenSubtitlesClient({ apiKey: "key", fetch: api.fetch })];
    app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db, jellyfin }), jellyfin, jellyfinSession: SHARED_SESSION, subtitleProviders });
    cookie = "";
    cookie = cookieOf(await send("POST", "/api/auth/sign-up/email", { username: "marcel", password: "geheim123" }));
  }

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());
  beforeEach(async () => await setup());

  const search = (source: string) => send("GET", `/api/jellyfin/items/${EPISODE_ID}/subtitle-search?source=${source}`);

  it("sucht nur in der gewählten Quelle", async () => {
    expect((await search("jellyfin")).json()).toMatchObject({ results: [{ provider: "Open Subtitles" }] });
    expect(api.calls).toHaveLength(0);

    const found = (await search("opensubtitles")).json();
    expect(found).toMatchObject({ results: [{ id: "os_11", provider: "OpenSubtitles" }], configured: true });
    expect(found.results).toHaveLength(1);
    expect(api.calls[0].url.searchParams.get("parent_imdb_id")).toBe("131179");

    expect((await search("jimaku")).json()).toEqual({ results: [], providers: null, configured: false });
    expect((await search("andere")).statusCode).toBe(400);
  });

  it("importiert einen Treffer und lehnt IDs nicht eingerichteter Quellen ab", async () => {
    const use = (remoteSubtitleId: string) => send("POST", "/api/jellyfin/import", { itemId: EPISODE_ID, remoteSubtitleId });
    expect((await use("jm_7_x.srt")).statusCode).toBe(400);
    const imported = await use("os_11");
    expect(imported.statusCode).toBe(201);
    expect(imported.json().subtitleCount).toBe(1);
  });

  it("tauscht die Untertitel einer importierten Folge aus", async () => {
    const { mediaUnitId } = (await send("POST", "/api/jellyfin/import", { itemId: EPISODE_ID })).json();
    const before = (await send("GET", `/api/media-units/${mediaUnitId}`)).json();
    const change = (itemId: string) => send("POST", "/api/jellyfin/import", { itemId, mediaUnitId, remoteSubtitleId: "os_11" });

    const changed = await change(EPISODE_ID);
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ mediaUnitId, subtitleCount: 1 });
    const after = (await send("GET", `/api/media-units/${mediaUnitId}`)).json();
    expect(after).toMatchObject({ jellyfinItemId: EPISODE_ID, jellyfinMediaSourceId: before.jellyfinMediaSourceId, title: before.title });

    expect((await change("f".repeat(32))).statusCode).toBe(400);
  });

  it("meldet den Fehler der Quelle", async () => {
    await setup(() => new Response("", { status: 503 }));
    const response = await search("opensubtitles");
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe("OpenSubtitles responded with 503");
  });
});
