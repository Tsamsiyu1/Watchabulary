// Service Worker: zeigt die Benachrichtigungen (siehe backend/src/reminders).
// Er speichert nichts zwischen, die App kommt immer frisch vom Server.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const { title = "Watchabulary", body = "", url = "/review", tag = "reminder", badge, actions = [] } = event.data?.json() ?? {};
  event.waitUntil(
    Promise.all([
      show(title, { body, tag, actions, data: { url, actions } }),
      badge === undefined ? undefined : self.navigator.setAppBadge?.(badge)?.catch(() => {}),
    ]),
  );
});

const show = (title, options) =>
  self.registration.showNotification(title, {
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    // Eine neue Nachricht ersetzt die alte derselben Art und meldet sich trotzdem wieder
    renotify: true,
    ...options,
  });

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "snooze") return event.waitUntil(snooze(event.notification));
  const url = new URL(event.notification.data?.url ?? "/review", self.location.origin);
  event.waitUntil(open(url));
});

/** „Später erinnern“: Wann, weiß der Server. Erreicht ihn das Gerät nicht, bleibt die Nachricht stehen. */
async function snooze({ title, body, tag, data }) {
  try {
    const subscription = await self.registration.pushManager.getSubscription();
    const response = await fetch("/api/push/snooze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: subscription?.endpoint }),
    });
    if (!response.ok) throw new Error(`Snooze failed: ${response.status}`);
  } catch {
    await show(title, { body, tag, actions: data?.actions ?? [], data, renotify: false });
  }
}

/** Holt die offene App nach vorn oder öffnet sie. Wer schon lernt, bleibt bei seiner Karte. */
async function open(url) {
  const [client] = await self.clients.matchAll({ type: "window" });
  if (!client) return self.clients.openWindow(url.href);
  if (new URL(client.url).pathname !== url.pathname) await client.navigate(url.href).catch(() => {});
  return client.focus();
}
