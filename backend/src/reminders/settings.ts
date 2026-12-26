import { z } from "zod";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must look like 18:00");

/** Welche Benachrichtigungen ein Gerät bekommt. Jede lässt sich für sich ausschalten und behält dabei ihre Werte. */
export const reminderSettingsSchema = z.object({
  /** Täglich zu einer Uhrzeit, wenn Karten anstehen */
  daily: z.object({ on: z.boolean(), time }),
  /** Zweite am Tag, aber nur, wenn heute noch nichts gelernt wurde */
  evening: z.object({ on: z.boolean(), time }),
  /** Sobald mehr als `count` Wiederholungen fällig sind */
  threshold: z.object({ on: z.boolean(), count: z.int().min(1).max(9999) }),
  /** Neue Folgen von Serien, die der Nutzer lernt */
  episodes: z.object({ on: z.boolean() }),
  /** Knopf „Später erinnern“ in der Nachricht */
  snooze: z.object({ on: z.boolean(), minutes: z.int().min(5).max(24 * 60) }),
  /** In dieser Zeit kommt nur, was eine feste Uhrzeit hat oder auf „Später“ gestellt wurde */
  quiet: z.object({ on: z.boolean(), from: time, until: time }),
});
export type ReminderSettings = z.infer<typeof reminderSettingsSchema>;

/** Was auf einem Gerät schon erledigt ist. Tage stehen als 2027-01-04. */
export interface ReminderState {
  /** Tag beim Nutzer, für den die tägliche bzw. die abendliche Erinnerung erledigt ist */
  dailyOn?: string;
  eveningOn?: string;
  /** Lerntag, an dem gemeldet wurde, dass es zu viele sind. Leer, sobald es wieder weniger sind. */
  thresholdOn?: string;
  /** „Später erinnern“ bis zu diesem Zeitpunkt (Millisekunden) */
  snoozedUntil?: number;
  /** Höchste media_units.id, die schon gemeldet ist oder beim Einschalten da war */
  episodesAfter?: number;
}
