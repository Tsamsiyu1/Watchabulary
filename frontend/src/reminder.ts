import { ref } from "vue";

import { api, type Reminder, type ReminderSettings } from "./api/client";
import { isApple, isInstalled } from "./install";
import { t } from "./i18n";

/** Benachrichtigungen auf diesem Gerät, null = aus */
export const reminder = ref<Reminder | null>(null);

/** Vorschlag für ein Gerät, auf dem noch nichts eingeschaltet ist */
export const defaultSettings = (): ReminderSettings => ({
  daily: { on: true, time: "18:00" },
  evening: { on: true, time: "20:30" },
  threshold: { on: true, count: 20 },
  episodes: { on: true },
  snooze: { on: true, minutes: 60 },
  quiet: { on: true, from: "22:00", until: "08:00" },
});

const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Warum hier keine Erinnerung möglich ist, null = sie ist möglich */
export function reminderProblem(): string | null {
  if (!window.isSecureContext) return t("Reminders need an HTTPS address. Open Watchabulary with https:// to use them.");
  if (canPush()) return null;
  return isApple && !isInstalled.value
    ? t("On iPhone and iPad, reminders work once Watchabulary is on your Home Screen and you open it from there.")
    : t("This browser does not support notifications.");
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function currentSubscription() {
  if (!canPush()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Stand vom Server holen. Ist das Gerät in eine andere Zeitzone gereist, gelten die Uhrzeiten ab jetzt dort. */
export async function loadReminder() {
  const subscription = await currentSubscription();
  let current = subscription && (await api.getReminder(subscription.endpoint)).reminder;
  if (subscription && current && current.timeZone !== timeZone()) {
    current = (await api.saveReminder(subscription, { ...current, timeZone: timeZone() })).reminder;
  }
  reminder.value = current;
}

/** Einschalten oder die Auswahl ändern. Muss direkt auf einen Klick folgen, sonst fragt der Browser nicht um Erlaubnis. */
export async function saveReminder(settings: ReminderSettings) {
  if ((await Notification.requestPermission()) !== "granted") {
    throw new Error(t("Notifications are blocked. Allow them for Watchabulary in the settings of your browser or phone."));
  }
  let subscription = await currentSubscription();
  if (!subscription || !reminder.value) {
    // Eine alte Anmeldung kann noch zum Schlüssel eines anderen Servers gehören
    await subscription?.unsubscribe();
    const { publicKey } = await api.pushKey();
    const registration = await navigator.serviceWorker.ready;
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  }
  reminder.value = (await api.saveReminder(subscription, { settings, timeZone: timeZone() })).reminder;
}

export async function turnOffReminder() {
  const subscription = await currentSubscription();
  if (subscription) {
    await api.deleteReminder(subscription.endpoint);
    await subscription.unsubscribe();
  }
  reminder.value = null;
}

export async function testReminder() {
  const subscription = await currentSubscription();
  if (!subscription) throw new Error(t("Reminders are off on this device."));
  await api.testReminder(subscription.endpoint);
}
