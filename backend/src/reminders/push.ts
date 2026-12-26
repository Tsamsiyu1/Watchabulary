import { eq } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";

import type { Db } from "../db/index.js";
import { serverSettings } from "../db/schema.js";

/** Eigener Eintrag in server_settings: der Schlüssel, mit dem sich der Server bei den Push-Diensten ausweist */
const VAPID_KEYS = "vapidKeys";
/** Die Push-Dienste verlangen eine Kontaktadresse. Apple lehnt lokale Adressen ab, deshalb nicht die eigene. */
const VAPID_SUBJECT = "https://github.com/Tsamsiyu1/Watchabulary";

/** Nach so vielen Sekunden verfällt die Nachricht, wenn das Gerät aus ist */
const TTL_SECONDS = 12 * 60 * 60;

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/**
 * Push-Dienste der Browser: Chrome und Edge auf Android, Firefox, Safari, Edge auf Windows. Der Server schickt
 * nur dorthin, sonst könnte ein Nutzer ihn beliebige Adressen im eigenen Netz aufrufen lassen.
 */
const PUSH_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

export function isPushEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname, port, username } = new URL(value);
  return protocol === "https:" && !port && !username && PUSH_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  /** Eine neue Nachricht ersetzt die vorige derselben Art */
  tag: "reminder" | "episodes";
  title: string;
  body: string;
  /** Seite, die ein Tipp auf die Nachricht öffnet */
  url: string;
  /** Zahl am App-Symbol */
  badge?: number;
  /** Knöpfe unter der Nachricht, siehe frontend/public/sw.js. Android zeigt höchstens zwei. */
  actions?: { action: "open" | "snooze"; title: string }[];
}

/** "gone": Der Browser nimmt keine Nachrichten mehr an, das Gerät kann weg */
export type PushResult = "sent" | "gone";

export interface PushSender {
  publicKey(): Promise<string>;
  send(target: PushTarget, message: PushMessage): Promise<PushResult>;
}

export function createPushSender(db: Db): PushSender {
  let keys: Promise<VapidKeys> | undefined;

  const loadKeys = () =>
    db.transaction(async (tx) => {
      const stored = await tx.select().from(serverSettings).where(eq(serverSettings.key, VAPID_KEYS)).get();
      if (stored) return stored.value as VapidKeys;
      const created = generateVAPIDKeys();
      await tx.insert(serverSettings).values({ key: VAPID_KEYS, value: created }).run();
      return created;
    });

  const getKeys = () => {
    keys ??= loadKeys().catch((error) => {
      keys = undefined;
      throw error;
    });
    return keys;
  };

  return {
    publicKey: async () => (await getKeys()).publicKey,

    async send({ endpoint, p256dh, auth }, message) {
      const { publicKey, privateKey } = await getKeys();
      try {
        await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(message), {
          vapidDetails: { subject: VAPID_SUBJECT, publicKey, privateKey },
          TTL: TTL_SECONDS,
          // Ersetzt eine der gleichen Art, die das Gerät noch nicht abgeholt hat
          topic: message.tag,
          // Sonst hält Android sie im Ruhezustand zurück, bis das Handy wieder benutzt wird
          urgency: "high",
          timeout: 10_000,
        });
        return "sent";
      } catch (error) {
        if (!(error instanceof WebPushError)) throw error;
        if ([404, 410].includes(error.statusCode)) return "gone";
        // Ohne die Adresse des Geräts, die im ursprünglichen Fehler steht und sonst ins Protokoll käme
        throw new Error(`Push service answered ${error.statusCode}: ${error.body.slice(0, 200)}`);
      }
    },
  };
}
