import { ref } from "vue";

/** Chrome und Edge: Damit lässt sich die Installation aus der App heraus anbieten. Fehlt in den DOM-Typen. */
interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Läuft als App vom Startbildschirm, nicht im Browser */
export const isInstalled = ref(
  window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true,
);

/** iPads geben sich als Mac aus, haben aber einen Touchscreen */
export const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export const installPrompt = ref<InstallPrompt | null>(null);

// Der Browser meldet sich nur einmal kurz nach dem Laden, deshalb hier und nicht erst auf der Kontoseite
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt.value = event as InstallPrompt;
});
window.addEventListener("appinstalled", () => {
  installPrompt.value = null;
  isInstalled.value = true;
});

export async function install() {
  const prompt = installPrompt.value;
  // Jede Aufforderung gilt nur einmal, nach einem Nein schickt der Browser später eine neue
  installPrompt.value = null;
  await prompt?.prompt();
}

export function registerServiceWorker() {
  navigator.serviceWorker?.register("/sw.js").catch((error) => console.warn("Service worker:", error));
}

/** Zahl der anstehenden Karten am App-Symbol, wo das System es kann */
export function showBadge(count: number) {
  navigator.setAppBadge?.(count).catch(() => {});
}
