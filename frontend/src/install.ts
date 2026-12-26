import { computed, ref } from "vue";

import { isPhone } from "./layout";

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
  // Im Browser bietet die App sich danach nicht mehr an, außer sie wird entfernt (dann kommt beforeinstallprompt wieder)
  remember("installed");
});

const OFFER_KEY = "watchabulary.install-offer";
/** So lange bleibt das Angebot nach „Not now“ weg */
const OFFER_PAUSE_MS = 30 * 24 * 60 * 60_000;

function storedAnswer() {
  try {
    return localStorage.getItem(OFFER_KEY);
  } catch {
    return null;
  }
}

/** "installed" oder der Zeitpunkt von „Not now“ */
const answer = ref(storedAnswer());

function remember(value: string) {
  answer.value = value;
  try {
    localStorage.setItem(OFFER_KEY, value);
  } catch {
    // Ohne Speicher (z. B. privates Fenster) kommt das Angebot beim nächsten Laden wieder
  }
}

export const dismissOffer = () => remember(String(Date.now()));

export const isAndroid = /Android/.test(navigator.userAgent);

const isMobile = isApple ? navigator.maxTouchPoints > 1 : isAndroid;

/** Beim Öffnen auf Handy oder Tablet anbieten, die App zu installieren. Chrome gibt den Knopf dazu erst nach kurzer Nutzung frei. */
export const offerInstall = computed(() => {
  if (isInstalled.value || !(isMobile || (isPhone.value && navigator.maxTouchPoints > 0))) return false;
  if (answer.value === "installed") return installPrompt.value !== null;
  return Date.now() - Number(answer.value ?? 0) > OFFER_PAUSE_MS;
});

export async function install() {
  const prompt = installPrompt.value;
  // Jede Aufforderung gilt nur einmal, nach einem Nein schickt der Browser später eine neue
  installPrompt.value = null;
  if (!prompt) return;
  const { outcome } = await prompt.prompt();
  if (outcome === "dismissed") dismissOffer();
}

export function registerServiceWorker() {
  navigator.serviceWorker?.register("/sw.js").catch((error) => console.warn("Service worker:", error));
}

/** Zahl der anstehenden Karten am App-Symbol, wo das System es kann */
export function showBadge(count: number) {
  navigator.setAppBadge?.(count).catch(() => {});
}
