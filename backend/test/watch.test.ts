import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { createServerSettings } from "../src/server/settings.js";
import type { Access } from "../src/users/access.js";
import type { LearnerWord } from "../src/vocabulary/sentence-words.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";
import { createFakeJellyfin, EPISODE_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

const dictionary: Dictionary = {
  lookup: async (baseForm) => ({ jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: baseForm }] }),
};

let tokenizer: Tokenizer;
let db: Db;
let app: FastifyInstance;
let fake: ReturnType<typeof createFakeJellyfin>;
let admin: string;
let user: string;
let unitId: number;

type Method = "GET" | "POST" | "PUT" | "DELETE";
const call = (method: Method, url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie }, ...(payload ? { payload } : {}) });
const signUp = async (username: string) => cookieOf(await call("POST", "/api/auth/sign-up/email", "", { username, password: "geheim123" }));
const watch = (cookie: string, quality?: string) => call("POST", `/api/media-units/${unitId}/playback`, cookie, { quality });
const allow = async (access: Partial<Access> = {}, username = "berta") => {
  const { id } = (await call("GET", "/api/admin/users", admin)).json().find((entry: { username: string }) => entry.username === username);
  const full: Access = { libraries: null, maxAge: null, allowUnrated: false, titles: [], watchVideos: true, exportMedia: true };
  expect((await call("PUT", `/api/admin/users/${id}/access`, admin, { ...full, ...access })).statusCode).toBe(204);
};
const watchable = async (cookie: string) => (await call("GET", `/api/media-units/${unitId}`, cookie)).json().watchable;

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  fake = createFakeJellyfin();
  app = await buildApp({
    db,
    tokenizer,
    dictionary,
    auth: testAuth({ db }),
    jellyfin: fake.client,
    jellyfinSession: SHARED_SESSION,
    settings: await createServerSettings(db),
  });
  admin = await signUp("marcel");
  user = await signUp("berta");
  unitId = (await call("POST", "/api/jellyfin/import", admin, { itemId: EPISODE_ID })).json().mediaUnitId;
  fake.rawCalls.length = 0;
});

describe("Ganze Folgen schauen", () => {
  it("gibt das ganze Video heraus und beendet es wieder", async () => {
    const started = await watch(admin);
    expect(started.statusCode).toBe(201);
    const { id, ...rest } = started.json();
    expect(rest).toEqual({ duration: 60, maxQuality: "1080p" });
    expect(Object.fromEntries(new URLSearchParams(fake.rawCalls[0].path.split("?")[1]))).toMatchObject({ PlaySessionId: id, AudioStreamIndex: "1", MaxHeight: "1080" });

    const playlist = (await call("GET", `/api/jellyfin/playback/${id}/scene.m3u8`, admin)).body;
    expect(playlist.split("\n").filter((line) => line.endsWith(".ts"))).toHaveLength(20);
    expect((await call("GET", `/api/jellyfin/playback/${id}/19.ts`, admin)).body).toBe("segment");
    expect((await call("GET", `/api/jellyfin/playback/${id}/20.ts`, admin)).statusCode).toBe(404);

    expect((await call("DELETE", `/api/jellyfin/playback/${id}`, admin)).statusCode).toBe(204);
    expect((await call("GET", `/api/jellyfin/playback/${id}/0.ts`, admin)).statusCode).toBe(404);
  });

  it("nimmt eine niedrigere Qualität an, aber keine höhere als der Admin", async () => {
    const height = async (quality?: string) => {
      fake.rawCalls.length = 0;
      expect((await watch(admin, quality)).statusCode).toBe(201);
      return new URLSearchParams(fake.rawCalls[0].path.split("?")[1]).get("MaxHeight");
    };
    expect(await height("480p")).toBe("480");
    expect(await height("original")).toBe("1080");
    expect(await height("unsinn")).toBe("1080");
    await call("PUT", "/api/admin/settings", admin, { videoQuality: "720p" });
    expect(await height("1080p")).toBe("720");
  });

  it("ist ohne Erlaubnis nur etwas für Admins", async () => {
    expect([await watchable(admin), await watchable(user)]).toEqual([true, false]);
    expect((await watch(user)).statusCode).toBe(403);
    expect((await watch("")).statusCode).toBe(401);
    expect(fake.rawCalls).toEqual([]);

    await allow();
    expect(await watchable(user)).toBe(true);
    // Nur dieses Konto, kein anderes
    const other = await signUp("clara");
    expect(await watchable(other)).toBe(false);
    expect((await watch(other)).statusCode).toBe(403);
    const { id } = (await watch(user)).json();
    expect((await call("GET", `/api/jellyfin/playback/${id}/0.ts`, user)).statusCode).toBe(200);
    // Gehört dem, der sie angefordert hat
    expect((await call("GET", `/api/jellyfin/playback/${id}/0.ts`, admin)).statusCode).toBe(404);
    // Alles andere in Jellyfin bleibt zu
    expect((await call("GET", `/api/jellyfin/videos/${EPISODE_ID}/master.m3u8`, user)).statusCode).toBe(403);

    // Zurückgenommen gilt es auch für laufende Videos, Szenen gehen weiter
    await allow({ watchVideos: false });
    expect((await call("GET", `/api/jellyfin/playback/${id}/1.ts`, user)).statusCode).toBe(403);
    const [line] = (await call("GET", `/api/media-units/${unitId}/lines`, user)).json();
    const scene = (await call("POST", `/api/jellyfin/scenes/${line.id}`, user, {})).json();
    expect((await call("GET", `/api/jellyfin/playback/${scene.id}/0.ts`, user)).statusCode).toBe(200);
  });

  it("hält sich an die Rechte des Nutzers, auch mitten in der Folge", async () => {
    await allow();
    const { id } = (await watch(user)).json();
    await allow({ libraries: [] });

    expect((await call("GET", `/api/jellyfin/playback/${id}/1.ts`, user)).statusCode).toBe(403);
    expect((await watch(user)).statusCode).toBe(404);
    expect((await call("GET", `/api/media-units/${unitId}/lines`, user)).statusCode).toBe(404);
  });

  it("meldet Titel ohne Video", async () => {
    const { mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
      content: "1\n00:00:01,000 --> 00:00:02,000\n猫がいる。\n",
      media: { title: "Ohne Video", type: "movie" },
      unit: { type: "movie" },
    });
    unitId = mediaUnitId;
    expect(await watchable(admin)).toBe(false);
    expect((await watch(admin)).statusCode).toBe(404);
  });
});

describe("Untertitel im Player", () => {
  it("liefert alle Zeilen mit Lesungen und zu jedem Wort den Lernstand", async () => {
    const lines = (await call("GET", `/api/media-units/${unitId}/lines`, admin)).json();
    expect(lines).toEqual([{ id: expect.any(Number), startTime: 1000, endTime: 3000, text: "パンを食べました。", furigana: [{ start: 3, end: 5, reading: "たべ" }] }]);

    const eaten = async () =>
      (await call("GET", `/api/subtitles/${lines[0].id}/words`, admin)).json<LearnerWord[]>().find((word) => word.baseForm === "食べる")!;
    const form = await eaten();
    expect(form).toMatchObject({ kind: "form", stage: "new" });
    expect((await call("PUT", `/api/progress/${form.kind}/${form.id}`, admin, { status: "learning" })).statusCode).toBe(200);
    expect(await eaten()).toMatchObject({ id: form.id, stage: "planned" });

    // Im anderen Lernmodus geht es um die Grundform
    await call("PUT", "/api/settings", admin, { learningMode: "lemma" });
    const lemma = await eaten();
    expect(lemma).toMatchObject({ kind: "lemma", stage: "new" });
    expect((await call("PUT", `/api/progress/${lemma.kind}/${lemma.id}`, admin, { status: "known" })).statusCode).toBe(200);
    expect(await eaten()).toMatchObject({ stage: "learned" });
  });
});
