import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { pushDevices } from "../db/schema.js";
import { getReviewCounts } from "../review/review.js";
import { getLearningMode } from "../users/settings.js";
import { learningDayStart, localTime } from "./local-time.js";
import type { PushMessage, PushSender, PushTarget } from "./push.js";

/** So lange nach der eingestellten Uhrzeit wird noch erinnert, etwa nach einem Neustart oder wenn der Push-Dienst ausfällt */
const WINDOW_MINUTES = 60;

export interface Reminder {
  /** "18:00" */
  time: string;
  timeZone: string;
}

const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

const ownDevice = (userId: number, endpoint: string) => and(eq(pushDevices.userId, userId), eq(pushDevices.endpoint, endpoint));

export async function getDevice(db: Db, userId: number, endpoint: string) {
  return await db.select().from(pushDevices).where(ownDevice(userId, endpoint)).get();
}

/** Schaltet die Erinnerung auf einem Gerät ein oder ändert sie. Ein Gerät gehört immer dem, der es zuletzt eingerichtet hat. */
export async function saveDevice(db: Db, userId: number, target: PushTarget, { time, timeZone }: Reminder, now = new Date()) {
  const local = localTime(now, timeZone);
  const values = {
    userId,
    ...target,
    remindAt: time,
    timeZone,
    // Ist die Uhrzeit heute schon vorbei, geht es morgen los
    remindedOn: local.minutes >= toMinutes(time) ? local.date : null,
  };
  // Kein „on conflict“: Das schreibt Drizzle so, dass Postgres es nicht versteht
  await db.transaction(async (tx) => {
    await tx.delete(pushDevices).where(eq(pushDevices.endpoint, target.endpoint)).run();
    await tx.insert(pushDevices).values(values).run();
  });
}

export async function removeDevice(db: Db, userId: number, endpoint: string) {
  await db.delete(pushDevices).where(ownDevice(userId, endpoint)).run();
}

export function reminderMessage(due: number): PushMessage {
  return {
    title: "Time to review",
    body: `${due} ${due === 1 ? "card is" : "cards are"} waiting for you.`,
    url: "/review",
    badge: due,
  };
}

/** Erinnert alle Geräte, bei denen es so weit ist, höchstens einmal am Tag und nur, wenn Karten anstehen. */
export async function sendReminders(
  db: Db,
  push: Pick<PushSender, "send">,
  { now = new Date(), onError = () => {} }: { now?: Date; onError?: (error: unknown) => void } = {},
) {
  for (const device of await db.select().from(pushDevices).all()) {
    try {
      const local = localTime(now, device.timeZone);
      const late = local.minutes - toMinutes(device.remindAt);
      if (device.remindedOn === local.date || late < 0 || late > WINDOW_MINUTES) continue;

      const mode = await getLearningMode(db, device.userId);
      const counts = await getReviewCounts(db, device.userId, { mode, dayStart: learningDayStart(now, device.timeZone), now });
      const due = counts.new + counts.learning + counts.review;
      if (due > 0 && (await push.send(device, reminderMessage(due))) === "gone") {
        await db.delete(pushDevices).where(eq(pushDevices.id, device.id)).run();
        continue;
      }
      // Erst nach dem Senden: Scheitert es, versucht es der nächste Durchlauf noch einmal
      await db.update(pushDevices).set({ remindedOn: local.date }).where(eq(pushDevices.id, device.id)).run();
    } catch (error) {
      onError(error);
    }
  }
}

/** Sieht jede Minute nach, wer erinnert werden will. Gibt eine Funktion zum Anhalten zurück. */
export function startReminders(db: Db, push: PushSender, onError: (error: unknown) => void) {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    running ??= sendReminders(db, push, { onError })
      .catch(onError)
      .finally(() => (running = null));
  }, 60_000);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
