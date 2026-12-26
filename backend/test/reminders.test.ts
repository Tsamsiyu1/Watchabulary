import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { learningProgress, lemmaMeanings, lemmas, media, mediaUnits, pushDevices, reviewLogs, serverSettings, studies, users } from "../src/db/schema.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { isTimeZone, learningDayStart, localTime } from "../src/reminders/local-time.js";
import { createPushSender, isPushEndpoint, type PushMessage, type PushResult, type PushSender } from "../src/reminders/push.js";
import { getDevice, isQuiet, saveDevice, sendReminders, snoozeDevice } from "../src/reminders/reminders.js";
import type { ReminderSettings } from "../src/reminders/settings.js";
import { buildApp } from "../src/server/app.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

const browserKeys = () => ({
  p256dh: createECDH("prime256v1").generateKeys("base64url"),
  auth: randomBytes(16).toString("base64url"),
});
const phone = { endpoint: "https://fcm.googleapis.com/fcm/send/phone", ...browserKeys() };
const berlin = "Europe/Berlin";

/** Nur die tägliche Erinnerung um 18 Uhr, alles andere nach Wunsch */
const settings = (change: Partial<ReminderSettings> = {}): ReminderSettings => ({
  daily: { on: true, time: "18:00" },
  evening: { on: false, time: "20:30" },
  threshold: { on: false, count: 2 },
  episodes: { on: false },
  snooze: { on: true, minutes: 60 },
  quiet: { on: true, from: "22:00", until: "08:00" },
  ...change,
});
const dailyAt = (time: string) => settings({ daily: { on: true, time } });
const noDaily = { daily: { on: false, time: "18:00" } };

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
    await saveDevice(db, userId, phone, { settings: settings(), timeZone: berlin }, new Date("2027-01-04T10:00:00Z"));
  });

  it("erinnert zur eingestellten Uhrzeit, einmal am Tag", async () => {
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: minutesLater(-1) });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: evening });
    await sendReminders(db, push, { now: minutesLater(1) });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ endpoint: phone.endpoint, message: { tag: "reminder", url: "/review", badge: 1 } });
    expect(sent[0].message.title).toContain("marcel");
    expect(sent[0].message.body).toMatch(/^1 card is waiting for you\. .*食べる/);
    expect(sent[0].message.actions).toEqual([{ action: "open", title: "Learn now" }, { action: "snooze", title: "Remind me later" }]);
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
    expect(sent[0].message.body).toMatch(/^1 Karte wartet auf dich\./);
    expect(sent[1].message.body).toMatch(/^2 Karten warten auf dich\./);
    // Jeden Tag ein anderer Titel
    expect(sent[0].message.title).not.toBe(sent[1].message.title);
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
    await saveDevice(db, userId, { ...phone, endpoint: `${phone.endpoint}-2` }, { settings: settings(), timeZone: berlin }, new Date("2027-01-04T10:00:00Z"));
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
    await saveDevice(db, userId, phone, { settings: dailyAt("17:30"), timeZone: berlin }, evening);
    await sendReminders(db, push, { now: evening });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: minutesLater(24 * 60 - 30) });
    expect(sent).toHaveLength(1);
  });

  /** Wie saveDevice am Vormittag, noch vor allen Uhrzeiten */
  const configure = (change: Partial<ReminderSettings>, now = new Date("2027-01-04T10:00:00Z")) =>
    saveDevice(db, userId, phone, { settings: settings(change), timeZone: berlin }, now);

  async function review(at: Date) {
    const { id: progressId } = (await db.select().from(learningProgress).limit(1).get())!;
    await db.insert(reviewLogs).values({ userId, progressId, rating: 3, state: 2, reviewedAt: at, log: {} }).run();
  }

  it("erinnert abends noch einmal, aber nur, wenn heute nichts gelernt wurde", async () => {
    await addDueCard("食べる");
    await configure({ evening: { on: true, time: "20:30" } });
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    await sendReminders(db, push, { now: minutesLater(150) });
    await sendReminders(db, push, { now: minutesLater(151) });
    expect(sent).toHaveLength(2);

    await review(minutesLater(24 * 60 + 10));
    await sendReminders(db, push, { now: minutesLater(24 * 60) });
    await sendReminders(db, push, { now: minutesLater(24 * 60 + 150) });
    expect(sent).toHaveLength(3);
  });

  it("schreibt abends, wie viele Tage in Folge gelernt wurde", async () => {
    await addDueCard("食べる");
    for (const day of [1, 2, 3]) await review(minutesLater(-day * 24 * 60));
    await configure({ ...noDaily, evening: { on: true, time: "18:00" } });
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    expect(sent[0].message.body).toContain("3 days in a row");
  });

  it("meldet sich, sobald zu viele Wiederholungen fällig sind, und erst wieder, wenn es zwischendurch weniger waren", async () => {
    await configure({ ...noDaily, threshold: { on: true, count: 2 } });
    const { push, sent } = fakePush();
    await addDueCard("食べる");
    await addDueCard("飲む");
    await sendReminders(db, push, { now: evening });
    expect(sent).toEqual([]);
    await addDueCard("見る");
    await sendReminders(db, push, { now: minutesLater(1) });
    await sendReminders(db, push, { now: minutesLater(2) });
    expect(sent.map(({ message }) => message.body)).toEqual([expect.stringMatching(/^3 words are due/)]);

    const waitUntil = (nextReviewAt: string) => db.update(learningProgress).set({ nextReviewAt: new Date(nextReviewAt) }).run();
    await waitUntil("2027-02-01");
    await sendReminders(db, push, { now: minutesLater(3) });
    await waitUntil("2027-01-01");
    await sendReminders(db, push, { now: minutesLater(4) });
    expect(sent).toHaveLength(2);
    // Liegen sie am nächsten Tag immer noch da, erinnert es noch einmal
    await sendReminders(db, push, { now: minutesLater(24 * 60) });
    expect(sent).toHaveLength(3);
  });

  it("meldet zu viele Wiederholungen weder nachts noch mitten im Lernen", async () => {
    await configure({ ...noDaily, threshold: { on: true, count: 1 } });
    await addDueCard("食べる");
    await addDueCard("飲む");
    const { push, sent } = fakePush();
    await review(minutesLater(-10));
    await sendReminders(db, push, { now: evening });
    await sendReminders(db, push, { now: minutesLater(5 * 60) });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: minutesLater(14 * 60) });
    expect(sent).toHaveLength(1);
  });

  it("schickt nicht zwei Erinnerungen auf einmal", async () => {
    await configure({ threshold: { on: true, count: 1 } });
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: minutesLater(-1) });
    await addDueCard("食べる");
    await addDueCard("飲む");
    await sendReminders(db, push, { now: evening });
    await sendReminders(db, push, { now: minutesLater(1) });
    expect(sent).toHaveLength(1);
  });

  it("erinnert später noch einmal, wenn jemand darum bittet", async () => {
    await addDueCard("食べる");
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    expect(await snoozeDevice(db, userId, phone.endpoint, evening)).toBe(true);
    await sendReminders(db, push, { now: minutesLater(59) });
    expect(sent).toHaveLength(1);
    await sendReminders(db, push, { now: minutesLater(60) });
    await sendReminders(db, push, { now: minutesLater(61) });
    expect(sent).toHaveLength(2);
    expect(await snoozeDevice(db, userId, "https://fcm.googleapis.com/fcm/send/other")).toBe(false);
  });

  it("lässt den Knopf weg, wenn er ausgeschaltet ist", async () => {
    await addDueCard("食べる");
    await configure({ snooze: { on: false, minutes: 60 } });
    const { push, sent } = fakePush();
    await sendReminders(db, push, { now: evening });
    expect(sent[0].message.actions?.map(({ action }) => action)).toEqual(["open"]);
  });

  it("meldet neue Folgen gesammelt und nur aus Serien, die man lernt", async () => {
    const addSeries = async (title: string) => (await db.insert(media).values({ title, type: "anime" }).returning({ id: media.id }).all())[0].id;
    const addEpisode = (mediaId: number, number: number, createdAt = evening) =>
      db.insert(mediaUnits).values({ mediaId, season: 1, number, type: "episode", title: `Folge ${number}`, createdAt }).run();
    const [studied, other] = [await addSeries("Conan"), await addSeries("Naruto")];
    await db.insert(studies).values({ userId, kind: "series", mediaId: studied, createdAt: evening }).run();
    await addEpisode(studied, 1);
    await configure({ ...noDaily, episodes: { on: true } });
    const { push, sent } = fakePush();
    await addEpisode(studied, 2);
    await addEpisode(studied, 3);
    await addEpisode(other, 1);
    await sendReminders(db, push, { now: minutesLater(5) });
    expect(sent).toEqual([]);
    await sendReminders(db, push, { now: minutesLater(10) });
    await sendReminders(db, push, { now: minutesLater(11) });
    expect(sent.map(({ message }) => message)).toEqual([{ tag: "episodes", title: "2 new episodes", body: "Conan S1E2, Conan S1E3", url: `/series/${studied}` }]);

    // Nachts wartet es bis zum Morgen
    await addEpisode(studied, 4, minutesLater(5 * 60));
    await sendReminders(db, push, { now: minutesLater(6 * 60) });
    expect(sent).toHaveLength(1);
    await sendReminders(db, push, { now: minutesLater(14 * 60) });
    expect(sent[1].message).toMatchObject({ title: "New episode: Conan", body: "S1E4 “Folge 4” is ready for you, marcel." });

    // Wer eine Serie erst später lernt, bekommt nicht alles von früher gemeldet
    await db.insert(studies).values({ userId, kind: "series", mediaId: other, createdAt: evening }).run();
    await sendReminders(db, push, { now: minutesLater(15 * 60) });
    expect(sent).toHaveLength(2);
  });

  it.each([
    ["22:00", "08:00", 23 * 60, true],
    ["22:00", "08:00", 7 * 60 + 59, true],
    ["22:00", "08:00", 8 * 60, false],
    ["12:00", "14:00", 13 * 60, true],
    ["12:00", "14:00", 15 * 60, false],
  ])("Ruhezeit %s bis %s", (from, until, minutes, quiet) => {
    expect(isQuiet({ on: true, from, until }, minutes)).toBe(quiet);
    expect(isQuiet({ on: false, from, until }, minutes)).toBe(false);
  });

  it("gehört dem, der das Gerät zuletzt eingerichtet hat", async () => {
    const [{ id: other }] = await db.insert(users).values({ username: "anna" }).returning({ id: users.id }).all();
    await saveDevice(db, other, phone, { settings: dailyAt("09:00"), timeZone: berlin });
    expect(await getDevice(db, userId, phone.endpoint)).toBeUndefined();
    expect((await getDevice(db, other, phone.endpoint))?.settings.daily.time).toBe("09:00");
  });
});

describe("API", () => {
  let app: FastifyInstance;
  let tokenizer: Tokenizer;
  let cookie: string;
  const fake = fakePush();
  const { endpoint, ...keys } = phone;
  const device = { endpoint, keys, settings: settings(), timeZone: berlin };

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
    expect((await call("POST", "/api/push/snooze", { endpoint })).statusCode).toBe(404);

    expect((await call("PUT", "/api/push/device", device)).statusCode).toBe(200);
    expect((await call("POST", "/api/push/device", { endpoint })).json()).toEqual({ reminder: { settings: settings(), timeZone: berlin } });
    expect((await call("POST", "/api/push/test", { endpoint })).statusCode).toBe(204);
    expect(fake.sent).toHaveLength(1);
    expect((await call("POST", "/api/push/snooze", { endpoint })).statusCode).toBe(204);

    expect((await call("DELETE", "/api/push/device", { endpoint })).statusCode).toBe(204);
    expect((await call("POST", "/api/push/device", { endpoint })).json()).toEqual({ reminder: null });
  });

  it.each([
    ["fremde Adresse", { endpoint: "https://192.168.1.1/" }],
    ["Uhrzeit", { settings: dailyAt("25:00") }],
    ["Schwelle", { settings: settings({ threshold: { on: true, count: 0 } }) }],
    ["Zeitzone", { timeZone: "Mars/Olympus" }],
    ["Schlüssel", { keys: { p256dh: "abc", auth: "abc" } }],
  ])("lehnt Ungültiges ab: %s", async (_name, change) => {
    expect((await call("PUT", "/api/push/device", { ...device, ...change })).statusCode).toBe(400);
  });
});
