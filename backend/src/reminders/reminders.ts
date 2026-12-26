import { and, asc, eq, gt, gte, inArray, lte, max } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { media, mediaUnits, pushDevices, reviewLogs, studies, users } from "../db/schema.js";
import { getLongestDueWord, getReviewCounts, type ReviewCounts } from "../review/review.js";
import { getLearningStats } from "../stats/stats.js";
import { isVisible } from "../users/access.js";
import { getLearningMode, getNativeLanguage } from "../users/settings.js";
import { getComprehension } from "../vocabulary/comprehension.js";
import { learningDayStart, localTime } from "./local-time.js";
import { episodesMessage, reminderMessage, testMessage, type NewEpisode, type ReminderKind } from "./messages.js";
import type { PushMessage, PushSender, PushTarget } from "./push.js";
import type { ReminderSettings, ReminderState } from "./settings.js";

const MINUTE = 60_000;
/** So lange nach der eingestellten Uhrzeit wird noch erinnert, etwa nach einem Neustart oder wenn der Push-Dienst ausfällt */
const WINDOW_MINUTES = 60;
/** Wer in dieser Zeit eine Karte bewertet hat, lernt gerade und braucht keine Meldung über zu viele */
const LEARNING_NOW_MS = 30 * MINUTE;
/** So lange muss die letzte neue Folge her sein: Dann sind ihre Wörter verarbeitet, und eine Staffel kommt als eine Nachricht */
const EPISODES_SETTLED_MS = 10 * MINUTE;

export interface Reminder {
  settings: ReminderSettings;
  timeZone: string;
}

type Device = typeof pushDevices.$inferSelect;

const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/** Liegt die Uhrzeit in der Ruhezeit? Die geht meist über Mitternacht. */
export function isQuiet({ on, from, until }: ReminderSettings["quiet"], minutes: number): boolean {
  if (!on) return false;
  const [start, end] = [toMinutes(from), toMinutes(until)];
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

const ownDevice = (userId: number, endpoint: string) => and(eq(pushDevices.userId, userId), eq(pushDevices.endpoint, endpoint));

export async function getDevice(db: Db, userId: number, endpoint: string) {
  return await db.select().from(pushDevices).where(ownDevice(userId, endpoint)).get();
}

const newestUnit = async (db: Db) => (await db.select({ id: max(mediaUnits.id) }).from(mediaUnits).get())?.id ?? 0;

/** Richtet ein Gerät ein oder ändert es. Es gehört immer dem, der es zuletzt eingerichtet hat. */
export async function saveDevice(db: Db, userId: number, target: PushTarget, { settings, timeZone }: Reminder, now = new Date()) {
  const local = localTime(now, timeZone);
  // Ist die Uhrzeit heute schon vorbei, geht es morgen los
  const passed = (time: string) => (local.minutes >= toMinutes(time) ? local.date : undefined);
  // Kein „on conflict“: Das schreibt Drizzle so, dass Postgres es nicht versteht
  await db.transaction(async (tx) => {
    const earlier = await getDevice(tx, userId, target.endpoint);
    const state: ReminderState = {
      dailyOn: passed(settings.daily.time),
      eveningOn: passed(settings.evening.time),
      // Mit einer neuen Schwelle zählt es von vorn
      thresholdOn: earlier?.settings.threshold.count === settings.threshold.count ? earlier.state.thresholdOn : undefined,
      snoozedUntil: earlier?.state.snoozedUntil,
      // Was beim Einschalten schon da ist, ist nicht neu
      episodesAfter: (earlier?.settings.episodes.on ? earlier.state.episodesAfter : undefined) ?? (await newestUnit(tx)),
    };
    await tx.delete(pushDevices).where(eq(pushDevices.endpoint, target.endpoint)).run();
    await tx.insert(pushDevices).values({ userId, ...target, settings, state, timeZone }).run();
  });
}

export async function removeDevice(db: Db, userId: number, endpoint: string) {
  await db.delete(pushDevices).where(ownDevice(userId, endpoint)).run();
}

const saveState = (db: Db, device: Device, state: ReminderState) => db.update(pushDevices).set({ state }).where(eq(pushDevices.id, device.id)).run();

/** Knopf „Später erinnern“ in einer Nachricht. false = Dieses Gerät ist nicht eingerichtet. */
export async function snoozeDevice(db: Db, userId: number, endpoint: string, now = new Date()): Promise<boolean> {
  const device = await getDevice(db, userId, endpoint);
  if (!device) return false;
  await saveState(db, device, { ...device.state, snoozedUntil: now.getTime() + device.settings.snooze.minutes * MINUTE });
  return true;
}

async function getName(db: Db, userId: number): Promise<string> {
  const user = await db.select({ name: users.name, displayUsername: users.displayUsername, username: users.username }).from(users).where(eq(users.id, userId)).get();
  return user!.name || user!.displayUsername || user!.username;
}

export async function testMessageFor(db: Db, device: Device): Promise<PushMessage> {
  return testMessage(await getName(db, device.userId), { language: await getNativeLanguage(db, device.userId), snooze: device.settings.snooze.on });
}

const hasLearnedSince = async (db: Db, userId: number, since: Date) =>
  (await db.select({ id: reviewLogs.id }).from(reviewLogs).where(and(eq(reviewLogs.userId, userId), gte(reviewLogs.reviewedAt, since))).limit(1).get()) !== undefined;

/** Welche Erinnerung gerade dran ist, wenn überhaupt, und was danach als erledigt gilt. Verschickt wird höchstens eine auf einmal. */
async function nextReminder(db: Db, device: Device, now: Date): Promise<{ kind: ReminderKind | null; counts: ReviewCounts | null; state: ReminderState }> {
  const { settings, userId, timeZone } = device;
  const state = { ...device.state };
  const local = localTime(now, timeZone);
  const dayStart = learningDayStart(now, timeZone);
  const learningDay = localTime(dayStart, timeZone).date;
  let counts: ReviewCounts | null = null;
  const count = async () => (counts ??= await getReviewCounts(db, userId, { mode: await getLearningMode(db, userId), dayStart, now }));
  const isTime = ({ on, time }: { on: boolean; time: string }, doneOn: string | undefined) => {
    const late = local.minutes - toMinutes(time);
    return on && doneOn !== local.date && late >= 0 && late <= WINDOW_MINUTES;
  };

  let kind: ReminderKind | null = null;
  if (state.snoozedUntil !== undefined && state.snoozedUntil <= now.getTime()) {
    kind = "snooze";
    delete state.snoozedUntil;
  }
  if (isTime(settings.daily, state.dailyOn)) {
    kind = "daily";
    state.dailyOn = local.date;
  }
  if (isTime(settings.evening, state.eveningOn)) {
    if (!(await hasLearnedSince(db, userId, dayStart))) kind = "evening";
    state.eveningOn = local.date;
  }

  if (settings.threshold.on) {
    const { learning, review } = await count();
    const tooMany = learning + review > settings.threshold.count;
    if (!tooMany) {
      delete state.thresholdOn;
    } else if (
      !kind &&
      state.thresholdOn !== learningDay &&
      state.snoozedUntil === undefined &&
      !isQuiet(settings.quiet, local.minutes) &&
      !(await hasLearnedSince(db, userId, new Date(now.getTime() - LEARNING_NOW_MS)))
    ) {
      kind = "threshold";
    }
    // Eine andere Erinnerung sagt auch, wie viele es sind
    if (tooMany && kind) state.thresholdOn = learningDay;
  }

  if (kind) {
    const { new: fresh, learning, review } = await count();
    if (fresh + learning + review === 0) kind = null;
    // „Später“ galt der vorigen Nachricht, diese ersetzt sie
    else delete state.snoozedUntil;
  }
  return { kind, counts, state };
}

async function writeReminder(db: Db, device: Device, kind: ReminderKind, counts: ReviewCounts, now: Date): Promise<PushMessage> {
  const { userId, timeZone, settings } = device;
  const mode = await getLearningMode(db, userId);
  const { streak } = await getLearningStats(db, userId, { mode, timeZone, now });
  const dayStart = learningDayStart(now, timeZone);
  const reviews = counts.learning + counts.review;
  return reminderMessage(
    kind,
    {
      name: await getName(db, userId),
      due: counts.new + reviews,
      reviews,
      streak: streak.current,
      learnedToday: streak.today,
      example: await getLongestDueWord(db, userId, { mode, dayStart, now }),
    },
    { language: await getNativeLanguage(db, userId), snooze: settings.snooze.on, day: Math.floor(dayStart.getTime() / (24 * 60 * MINUTE)) },
  );
}

/**
 * Folgen, die seit `after` dazukamen. Gemeldet werden die von Serien, aus denen der Nutzer etwas lernt. Die übrigen
 * gelten als erledigt, sonst wären sie auf einmal neu, wenn er die Serie später zu lernen beginnt.
 */
async function newEpisodes(db: Db, userId: number, after: number, now: Date): Promise<{ episodes: NewEpisode[]; last: number }> {
  const added = await db.select({ id: mediaUnits.id, createdAt: mediaUnits.createdAt }).from(mediaUnits).where(gt(mediaUnits.id, after)).all();
  // Es kommen vielleicht noch welche dazu
  if (added.some(({ createdAt }) => now.getTime() - createdAt.getTime() < EPISODES_SETTLED_MS)) return { episodes: [], last: after };
  if (!added.length) return { episodes: [], last: after };
  const last = Math.max(...added.map(({ id }) => id));
  const episodes = await db
    .select({ id: mediaUnits.id, mediaId: mediaUnits.mediaId, series: media.title, season: mediaUnits.season, number: mediaUnits.number, title: mediaUnits.title })
    .from(mediaUnits)
    .innerJoin(media, eq(mediaUnits.mediaId, media.id))
    .where(
      and(
        gt(mediaUnits.id, after),
        lte(mediaUnits.id, last),
        eq(mediaUnits.type, "episode"),
        isVisible(userId),
        inArray(mediaUnits.mediaId, db.select({ id: studies.mediaId }).from(studies).where(eq(studies.userId, userId))),
      ),
    )
    .orderBy(asc(media.title), asc(media.id), asc(mediaUnits.season), asc(mediaUnits.number), asc(mediaUnits.id))
    .all();
  return { episodes: episodes.map((episode) => ({ ...episode, understood: null })), last };
}

/** Verschickt, was auf einem Gerät ansteht. Den Stand merkt es sich erst nach dem Senden: Scheitert es, versucht es der nächste Durchlauf noch einmal. */
async function serveDevice(db: Db, push: Pick<PushSender, "send">, device: Device, now: Date) {
  const { userId, settings } = device;
  const gone = () => db.delete(pushDevices).where(eq(pushDevices.id, device.id)).run();

  const { kind, counts, state } = await nextReminder(db, device, now);
  if (kind && (await push.send(device, await writeReminder(db, device, kind, counts!, now))) === "gone") return gone();
  if (JSON.stringify(state) !== JSON.stringify(device.state)) await saveState(db, device, state);

  if (!settings.episodes.on || isQuiet(settings.quiet, localTime(now, device.timeZone).minutes)) return;
  const { episodes, last } = await newEpisodes(db, userId, state.episodesAfter ?? 0, now);
  if (last === state.episodesAfter) return;
  if (episodes.length) {
    if (episodes.length === 1) {
      const { total, percent } = await getComprehension(db, userId, await getLearningMode(db, userId), episodes[0].id);
      if (total > 0) episodes[0].understood = percent;
    }
    const message = episodesMessage(episodes, await getName(db, userId), await getNativeLanguage(db, userId));
    if ((await push.send(device, message)) === "gone") return gone();
  }
  await saveState(db, device, { ...state, episodesAfter: last });
}

export async function sendReminders(
  db: Db,
  push: Pick<PushSender, "send">,
  { now = new Date(), onError = () => {} }: { now?: Date; onError?: (error: unknown) => void } = {},
) {
  for (const device of await db.select().from(pushDevices).all()) {
    try {
      await serveDevice(db, push, device, now);
    } catch (error) {
      onError(error);
    }
  }
}

/** Sieht jede Minute nach, wer eine Nachricht bekommt. Gibt eine Funktion zum Anhalten zurück. */
export function startReminders(db: Db, push: PushSender, onError: (error: unknown) => void) {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    running ??= sendReminders(db, push, { onError })
      .catch(onError)
      .finally(() => (running = null));
  }, MINUTE);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
