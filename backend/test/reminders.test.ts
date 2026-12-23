import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, pushDevices, serverSettings, users } from "../src/db/schema.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { isTimeZone, learningDayStart, localTime } from "../src/reminders/local-time.js";
import { createPushSender, isPushEndpoint, type PushMessage, type PushResult, type PushSender } from "../src/reminders/push.js";
import { getDevice, saveDevice, sendReminders } from "../src/reminders/reminders.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const browserKeys = () => ({
  p256dh: createECDH("prime256v1").generateKeys("base64url"),
  auth: randomBytes(16).toString("base64url"),
});
const phone = { endpoint: "https://fcm.googleapis.com/fcm/send/phone", ...browserKeys() };
const berlin = "Europe/Berlin";

/** Merkt sich, was verschickt würde. */
function fakePush() {
  const sent: { endpoint: string; message: PushMessage }[] = [];
  let answer: () => PushResult = () => "sent";
  const push: PushSender = {
    publicKey: async () => "public-key",
    async send({ endpoint }, message) {
      const result = answer();
      sent.push({ endpoint, message });
      return result;
    },
  };
  return { push, sent, answerWith: (next: () => PushResult) => (answer = next) };
}

describe("Ortszeit", () => {
  it("rechnet Tag und Uhrzeit in die Zeitzone um", () => {
    expect(localTime(new Date("2027-01-04T23:30:00Z"), berlin)).toEqual({ date: "2027-01-05", minutes: 30 });
    expect(localTime(new Date("2027-01-04T23:30:00Z"), "America/New_York")).toEqual({ date: "2027-01-04", minutes: 18 * 60 + 30 });
  });

  it.each([
    ["am Abend", "2027-01-04T17:00:00Z", "2027-01-04T03:00:00Z"],
    ["nach Mitternacht zählt der Vortag", "2027-01-05T01:00:00Z", "2027-01-04T03:00:00Z"],
    ["am Tag der Umstellung auf Sommerzeit", "2027-03-28T16:00:00Z", "2027-03-28T02:00:00Z"],
    ["kurz nach der Umstellung, Lerntag vom Vortag", "2027-03-28T01:30:00Z", "2027-03-27T03:00:00Z"],
  ])("Beginn des Lerntags: %s", (_name, now, start) => {
    expect(learningDayStart(new Date(now), berlin).toISOString()).toBe(new Date(start).toISOString());
  });

  it("erkennt Zeitzonen", () => {
    expect(isTimeZone(berlin)).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
  });
});

describe("Push-Dienste", () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });

  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("erlaubt %s", (url) => expect(isPushEndpoint(url)).toBe(true));

  it.each([
    "http://fcm.googleapis.com/abc",
    "https://192.168.1.1/",
    "https://evil-fcm.googleapis.com.example.org/",
    "https://notfcm.googleapis.com/",
    "https://fcm.googleapis.com:8443/",
    "quatsch",
  ])("lehnt %s ab", (url) => expect(isPushEndpoint(url)).toBe(false));

  it("erzeugt den Schlüssel des Servers nur einmal", async () => {
    const push = createPushSender(db);
    const [first, second] = await Promise.all([push.publicKey(), push.publicKey()]);
    expect(first).toHaveLength(87);
    expect(second).toBe(first);
    expect(await createPushSender(db).publicKey()).toBe(first);
    expect(await db.select().from(serverSettings).all()).toHaveLength(1);
  });
});

describe("Erinnerungen", () => {
  let db: Db;
  let userId: number;
  const evening = new Date("2027-01-04T17:00:00Z"); // 18:00 in Berlin
  const minutesLater = (minutes: number) => new Date(evening.getTime() + minutes * 60_000);

  /** Eine Karte, die am 1. Januar fällig wurde */
  async function addDueCard(baseForm: string) {
    const [{ id: lemmaId }] = await db.insert(lemmas).values({ baseForm, pos: "動詞" }).returning({ id: lemmas.id }).all();
    await db.insert(lemmaMeanings).values({ lemmaId, language: "eng", meaning: "to eat", position: 0 }).run();
    await db
      .insert(learningProgress)
      .values({ userId, lemmaId, status: "learning", addedAt: new Date("2026-12-01"), card: { state: 2, reps: 3 }, nextReviewAt: new Date("2027-01-01") })
      .run();
  }

  beforeEach(async () => {
    db = await createTestDb();
    [{ id: userId }] = await db.insert(users).values({ username: "marcel", learningMode: "lemma" }).returning({ id: users.id }).all();
    await saveDevice(db, userId, phone, { time: "18:00", timeZone: berlin }, new Date("2027-01-04T10:00:00Z"));
  });

  it("erinnert zur eingestellten Uhrzeit, einmal am Tag", async () => {
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: minutesLater(-1) });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: evening });
    await sendReminders(db, push, { now: minutesLater(1) });
    expect(sent).toEqual([
      { endpoint: phone.endpoint, message: { title: "Time to review", body: "1 card is waiting for you.", url: "/review", badge: 1 } },
    ]);
    await sendReminders(db, push, { now: minutesLater(24 * 60) });
    expect(sent).toHaveLength(2);
  });

  it("schreibt in der eigenen Sprache", async () => {
    await db.update(users).set({ nativeLanguage: "de", learningLanguage: "ja" }).where(eq(users.id, userId)).run();
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    await addDueCard("飲む");
    await sendReminders(db, push, { now: minutesLater(24 * 60) });
    expect(sent.map(({ message }) => [message.title, message.body])).toEqual([
      ["Zeit zum Wiederholen", "1 Karte wartet auf dich."],
      ["Zeit zum Wiederholen", "2 Karten warten auf dich."],
    ]);
  });

  it("bleibt still, wenn nichts ansteht", async () => {
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    expect(sent).toEqual([]);
  });

  it("holt eine verpasste Erinnerung nur kurz danach nach", async () => {
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: minutesLater(61) });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: minutesLater(60) });
    expect(sent).toHaveLength(1);
  });

  it("versucht es nach einem Fehler noch einmal, ohne die anderen Geräte aufzuhalten", async () => {
    await addDueCard("食べる");
    await saveDevice(db, userId, { ...phone, endpoint: `${phone.endpoint}-2` }, { time: "18:00", timeZone: berlin }, new Date("2027-01-04T10:00:00Z"));
    const { push, sent, answerWith } = fakePush();
    let calls = 0;
    answerWith(() => {
      if (++calls === 1) throw new Error("unavailable");
      return "sent";
    });
    const errors: unknown[] = [];
    await sendReminders(db, push, { now: evening, onError: (error) => errors.push(error) });
    expect([errors.length, sent.length]).toEqual([1, 1]);
    await sendReminders(db, push, { now: minutesLater(1) });
    expect(new Set(sent.map((s) => s.endpoint)).size).toBe(2);
  });

  it("vergisst Geräte, die der Push-Dienst nicht mehr kennt", async () => {
    await addDueCard("食べる");
    const { push, answerWith } = fakePush();
    answerWith(() => "gone");
    await sendReminders(db, push, { now: evening });
    expect(await db.select().from(pushDevices).all()).toEqual([]);
  });

  it("beginnt erst morgen, wenn die Uhrzeit heute schon vorbei ist", async () => {
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await saveDevice(db, userId, phone, { time: "17:30", timeZone: berlin }, evening);
    await sendReminders(db, push, { now: evening });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: minutesLater(24 * 60 - 30) });
    expect(sent).toHaveLength(1);
  });

  it("gehört dem, der das Gerät zuletzt eingerichtet hat", async () => {
    const [{ id: other }] = await db.insert(users).values({ username: "anna" }).returning({ id: users.id }).all();
    await saveDevice(db, other, phone, { time: "09:00", timeZone: berlin });
    expect(await getDevice(db, userId, phone.endpoint)).toBeUndefined();
    expect((await getDevice(db, other, phone.endpoint))?.remindAt).toBe("09:00");
  });
});

describe("API", () => {
  let app: FastifyInstance;
  let tokenizer: Tokenizer;
  let cookie: string;
  const fake = fakePush();
  const { endpoint, ...keys } = phone;
  const device = { endpoint, keys, time: "18:00", timeZone: berlin };

  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie, origin: ORIGIN } });

  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
    const db = await createTestDb();
    app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }), push: fake.push });
    cookie = cookieOf(
      await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "marcel", password: "geheim123" } }),
    );
  });
  afterAll(async () => {
    await app.close();
    tokenizer.close();
  });

  it("verlangt eine Anmeldung", async () => {
    expect((await app.inject({ method: "PUT", url: "/api/push/device", payload: device })).statusCode).toBe(401);
  });

  it("schaltet die Erinnerung ein, testet sie und schaltet sie aus", async () => {
    expect((await call("GET", "/api/push")).json()).toEqual({ publicKey: "public-key" });
    expect((await call("POST", "/api/push/device", { endpoint })).json()).toEqual({ reminder: null });
    expect((await call("POST", "/api/push/test", { endpoint })).statusCode).toBe(404);

    expect((await call("PUT", "/api/push/device", device)).statusCode).toBe(200);
    expect((await call("POST", "/api/push/device", { endpoint })).json()).toEqual({ reminder: { time: "18:00", timeZone: berlin } });
    expect((await call("POST", "/api/push/test", { endpoint })).statusCode).toBe(204);
    expect(fake.sent).toHaveLength(1);

    expect((await call("DELETE", "/api/push/device", { endpoint })).statusCode).toBe(204);
    expect((await call("POST", "/api/push/device", { endpoint })).json()).toEqual({ reminder: null });
  });

  it.each([
    ["fremde Adresse", { endpoint: "https://192.168.1.1/" }],
    ["Uhrzeit", { time: "25:00" }],
    ["Zeitzone", { timeZone: "Mars/Olympus" }],
    ["Schlüssel", { keys: { p256dh: "abc", auth: "abc" } }],
  ])("lehnt Ungültiges ab: %s", async (_name, change) => {
    expect((await call("PUT", "/api/push/device", { ...device, ...change })).statusCode).toBe(400);
  });
});
