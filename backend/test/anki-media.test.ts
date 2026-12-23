import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { inflateRawSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ankiFields } from "../src/anki/package.js";
import type { MediaExportStatus } from "../src/anki/media-export.js";
import type { Db } from "../src/db/index.js";
import { mediaUnits, users } from "../src/db/schema.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { loadClip, matroskaFrames } from "../src/jellyfin/clip.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";
import { createFakeJellyfin, EPISODE_ID, SHARED_SESSION } from "./helpers/fake-jellyfin.js";

/** Matroska-Element, Länge immer mit vier Bytes. Ohne Inhalt: unbekannte Länge, wie beim Schreiben in einen Strom */
function element(id: number, content?: Buffer): Buffer {
  const hex = id.toString(16);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content ? 0x1000_0000 + content.length : 0x1fff_ffff);
  return Buffer.concat([Buffer.from(hex.padStart(hex.length + (hex.length % 2), "0"), "hex"), size, content ?? Buffer.alloc(0)]);
}
const track = (number: number, type: number) => element(0xae, Buffer.concat([element(0xd7, Buffer.from([number])), element(0x83, Buffer.from([type]))]));
const block = (number: number, time: number, text: string) => {
  const head = Buffer.from([0x80 | number, 0, 0, 0x80]);
  head.writeInt16BE(time, 1);
  return element(0xa3, Buffer.concat([head, Buffer.from(text)]));
};
/** Zwei Cluster zu je einer Sekunde, alle 250 ms ein Bild (`v…`) und ein Tonstück (`a…`) */
const MKV = Buffer.concat([
  element(0x1a45dfa3, Buffer.from("Kopf")),
  element(0x18538067),
  element(0x1654ae6b, Buffer.concat([track(1, 1), track(2, 2)])),
  ...[0, 1000].flatMap((start) => [
    element(0x1f43b675),
    element(0xe7, Buffer.from([start >> 8, start & 0xff])),
    ...[0, 250, 500, 750].flatMap((time) => [block(1, time, `v${start + time};`), block(2, time, `a${start + time};`)]),
  ]),
]);

async function* inPieces(data: Buffer, size: number) {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

describe("Ausschnitt aus Jellyfin", () => {
  it("liest Bilder und Ton, egal wie der Strom zerteilt ankommt", async () => {
    for (const size of [1, 7, MKV.length]) {
      const frames = [];
      for await (const { type, time, data } of matroskaFrames(inPieces(MKV, size))) frames.push(`${type[0]}${time}=${data}`);
      expect(frames).toHaveLength(16);
      expect(frames[0]).toBe("v0=v0;");
      expect(frames.at(-1)).toBe("a1750=a1750;");
    }
  });

  it("behält bei einem abgerissenen Strom, was ganz da ist", async () => {
    const frames = [];
    for await (const frame of matroskaFrames(inPieces(MKV.subarray(0, -3), 50))) frames.push(frame);
    expect(frames).toHaveLength(15);
  });

  it("nimmt den Ton der Zeile und das Bild aus ihrer Mitte und beendet die Umwandlung", async () => {
    const fake = createFakeJellyfin({ clip: MKV });
    const request = { itemId: EPISODE_ID, mediaSourceId: EPISODE_ID, audioIndex: 2, startTime: 10_250, endTime: 11_000 };
    const clip = await loadClip(fake.client, SHARED_SESSION, "geraet", { ...request, audio: true, image: true });
    // Beginnt bei 10 s, die Zeile endet mit Nachlauf nach 1,25 s, ihre Mitte liegt bei 0,625 s
    expect(clip.audio?.toString()).toBe("a0;a250;a500;a750;a1000;");
    expect(clip.image?.toString()).toBe("v500;");

    const [load, stop] = fake.rawCalls;
    const query = new URL(load.path, "http://x").searchParams;
    expect(Object.fromEntries(query)).toMatchObject({ StartTimeTicks: "100000000", AudioStreamIndex: "2" });
    expect(stop).toMatchObject({ method: "DELETE" });
    expect(stop.path).toContain(`playSessionId=${query.get("PlaySessionId")}`);

    const imageOnly = await loadClip(fake.client, SHARED_SESSION, "geraet", { ...request, audio: false, image: true });
    expect(imageOnly.audio).toBeNull();
    expect(imageOnly.image?.toString()).toBe("v0;");
    expect(fake.rawCalls[2].path).toContain("StartTimeTicks=106250000");
  });
});

/** Ohne Bedeutung kommt ein Wort nicht in den Trainer */
const dictionary: Dictionary = {
  async lookup(baseForm) {
    return { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text: `<${baseForm}>` }] };
  },
};

describe("Anki-Export mit Ton und Bild", () => {
  const PATH = "/api/export/anki/media";
  let tokenizer: Tokenizer;
  let db: Db;
  let app: FastifyInstance;
  let fake: ReturnType<typeof createFakeJellyfin>;
  let admin: string;
  let user: string;
  let mediaId: number;

  const signUp = async (username: string) =>
    cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username, password: "geheim123" } }));
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, cookie: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie, origin: ORIGIN } });
  const finished = (cookie: string) =>
    vi.waitFor(async () => {
      const status = (await call("GET", PATH, cookie)).json().export as MediaExportStatus;
      expect(status.state).not.toBe("running");
      return status;
    });

  /** Dateien im Paket, Notizen nach Wort */
  function unpack(file: Buffer) {
    const files = new Map<string, Buffer>();
    for (let at = 0; file.readUInt32LE(at) === 0x04034b50; ) {
      const nameEnd = at + 30 + file.readUInt16LE(at + 26);
      const end = nameEnd + file.readUInt32LE(at + 18);
      const data = file.subarray(nameEnd, end);
      files.set(file.toString("utf8", at + 30, nameEnd), file.readUInt16LE(at + 8) ? inflateRawSync(data) : data);
      at = end;
    }
    const collection = new Database(files.get("collection.anki2")!);
    const rows = collection.prepare("SELECT flds FROM notes").all() as { flds: string }[];
    collection.close();
    const notes = rows.map(({ flds }) => Object.fromEntries(flds.split("\x1f").map((value, i) => [ankiFields[i], value])));
    return { files, names: JSON.parse(files.get("media")!.toString()) as Record<string, string>, notes: new Map(notes.map((note) => [note.Word, note])) };
  }

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  beforeEach(async () => {
    db = await createTestDb();
    fake = createFakeJellyfin({ clip: MKV });
    app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }), jellyfin: fake.client, jellyfinSession: SHARED_SESSION });
    admin = await signUp("marcel");
    user = await signUp("anna");
    const episode = (number: number, text: string) =>
      importSubtitles(db, tokenizer, dictionary, { content: `1\n00:00:10,250 --> 00:00:11,000\n${text}\n`, media: { title: "Conan", type: "anime" }, unit: { type: "episode", season: 1, number } });
    ({ mediaId } = await episode(1, "猫が水を飲む"));
    const { mediaUnitId } = await episode(2, "大きい猫と犬"); // nur diese Folge hat ein Video
    await db.update(mediaUnits).set({ jellyfinItemId: EPISODE_ID, jellyfinMediaSourceId: EPISODE_ID }).where(eq(mediaUnits.id, mediaUnitId)).run();
    for (const cookie of [admin, user]) expect((await call("PUT", `/api/media/${mediaId}/study`, cookie)).statusCode).toBeLessThan(300);
  });
  afterEach(() => app.close());

  it("legt beides in die Datei und zieht Sätze mit Video vor", async () => {
    const started = await call("POST", PATH, user, { audio: true, image: true });
    expect(started.statusCode).toBe(202);
    const status = await finished(user);
    // Alle Wörter der zweiten Folge stehen in einem Satz, der wird nur einmal geholt
    expect(status).toMatchObject({ state: "done", done: 1, total: 1, missing: 0, error: null });
    expect(status.withoutVideo).toBeGreaterThan(0);
    expect(fake.rawCalls.filter((entry) => entry.method === "GET")).toHaveLength(1);

    const file = await call("GET", `${PATH}/file`, user);
    expect(file.headers["content-disposition"]).toMatch(/watchabulary-.*\.apkg/);
    expect(file.rawPayload).toHaveLength(status.bytes);
    const { files, names, notes } = unpack(file.rawPayload);
    const cat = notes.get("猫")!;
    expect(cat.Source).toBe("Conan · S1E2");
    expect(cat.Audio).toBe(`[sound:${names[0]}]`);
    expect(cat.Image).toBe(`<img src="${names[1]}">`);
    expect(names[0]).toMatch(/^watchabulary-[0-9a-f]{16}\.mp3$/);
    expect(files.get("0")!.toString()).toBe("a0;a250;a500;a750;a1000;");
    expect(files.get("1")!.toString()).toBe("v500;");
    expect(notes.get("水")).toMatchObject({ Source: "Conan · S1E1", Audio: "", Image: "" });

    // Jeder sieht nur seinen eigenen Export
    expect((await call("GET", PATH, admin)).json()).toEqual({ allowed: true, export: null });
    expect((await call("GET", `${PATH}/file`, admin)).statusCode).toBe(404);
    expect((await call("DELETE", PATH, user)).statusCode).toBe(204);
    expect((await call("GET", `${PATH}/file`, user)).statusCode).toBe(404);
  });

  it("holt nur, was gewählt ist", async () => {
    expect((await call("POST", PATH, user, { audio: false, image: false })).statusCode).toBe(400);
    await call("POST", PATH, user, { image: true });
    await finished(user);
    const { names, notes } = unpack((await call("GET", `${PATH}/file`, user)).rawPayload);
    expect(Object.values(names)).toEqual([expect.stringMatching(/\.jpg$/)]);
    expect(notes.get("猫")!.Audio).toBe("");
  });

  it("nimmt nichts aus Titeln, die das Konto nicht sehen darf", async () => {
    await db.update(users).set({ maxAge: 12 }).where(eq(users.username, "anna")).run();
    await call("POST", PATH, user, { audio: true, image: true });
    expect(await finished(user)).toMatchObject({ state: "done", total: 0 });
    expect(fake.rawCalls).toEqual([]);
    const { names, notes } = unpack((await call("GET", `${PATH}/file`, user)).rawPayload);
    expect(names).toEqual({});
    expect(notes.get("猫")).toMatchObject({ Sentence: "", Audio: "", Image: "" });
  });

  it("braucht das Recht dazu, ohne Ton und Bild geht es immer", async () => {
    const permit = (username: string, exportMedia: boolean) => db.update(users).set({ exportMedia }).where(eq(users.username, username)).run();
    await call("POST", PATH, user, { audio: true, image: true });
    await finished(user);
    await permit("anna", false);
    expect((await call("GET", PATH, user)).json()).toEqual({ allowed: false, export: null });
    expect((await call("GET", `${PATH}/file`, user)).statusCode).toBe(403);
    expect((await call("POST", PATH, user, { audio: true, image: true })).statusCode).toBe(403);
    expect((await call("GET", "/api/export/anki", user)).statusCode).toBe(200);
    await permit("anna", true);
    expect((await call("GET", `${PATH}/file`, user)).statusCode).toBe(200);

    // Admins dürfen es auch ohne eigenes Recht
    await permit("marcel", false);
    expect((await call("POST", PATH, admin, { audio: true, image: true })).statusCode).toBe(202);
    await finished(admin);
  });

  it("meldet, wenn Jellyfin gar nichts liefert", async () => {
    fake.setClip(null);
    await call("POST", PATH, user, { audio: true, image: true });
    expect(await finished(user)).toMatchObject({ state: "failed", missing: 1, error: "Jellyfin could not prepare the scene (500)" });
    expect((await call("GET", `${PATH}/file`, user)).statusCode).toBe(404);
  });
});
