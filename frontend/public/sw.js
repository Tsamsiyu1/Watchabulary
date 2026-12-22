// Service Worker: zeigt die Erinnerungen an fällige Karten (siehe backend/src/reminders).
// Er speichert nichts zwischen, die App kommt immer frisch vom Server.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const { title = "Watchabulary", body = "", url = "/review", badge } = event.data?.json() ?? {};
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        // Eine neue Erinnerung ersetzt die alte
        tag: "reminder",
        data: { url },
      }),
      badge === undefined ? undefined : self.navigator.setAppBadge?.(badge)?.catch(() => {}),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/review", self.location.origin);
  event.waitUntil(open(url));
});

/** Holt die offene App nach vorn oder öffnet sie. Wer schon lernt, bleibt bei seiner Karte. */
async function open(url) {
  const [client] = await self.clients.matchAll({ type: "window" });
  if (!client) return self.clients.openWindow(url.href);
  if (new URL(client.url).pathname !== url.pathname) await client.navigate(url.href).catch(() => {});
  return client.focus();
}
