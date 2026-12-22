import { computed, ref, watch } from "vue";

import { authConfig } from "./auth";

/** Wann dieses Gerät Videos lädt, auch den Ton daraus: immer, nicht über mobile Daten oder nie */
export const videoModes = ["always", "no-mobile-data", "never"] as const;
export type VideoMode = (typeof videoModes)[number];

const STORAGE_KEY = "watchabulary.videos";

function stored(): VideoMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY) as VideoMode;
    return videoModes.includes(value) ? value : "always";
  } catch {
    return "always";
  }
}

/** Gilt pro Gerät, denn nur das Handy ist unterwegs */
export const videoMode = ref<VideoMode>(stored());
watch(videoMode, (value) => {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Ohne Speicher (z. B. privates Fenster) gilt die Einstellung nur bis zum Neuladen
  }
});

/** Art der Verbindung. Kennen nur Chrome und andere Chromium-Browser auf Android, fehlt in den DOM-Typen. */
const connection = (navigator as { connection?: EventTarget & { type?: string } }).connection;
export const canDetectMobileData = connection?.type !== undefined;

const mobileData = ref(connection?.type === "cellular");
connection?.addEventListener("change", () => (mobileData.value = connection.type === "cellular"));

export const videosAllowed = computed(() => videoMode.value === "always" || (videoMode.value === "no-mobile-data" && !mobileData.value));

/** Szenen lassen sich abspielen: Jellyfin ist verbunden, und Videos sind auf diesem Gerät gerade erlaubt */
export const canPlay = computed(() => Boolean(authConfig.value.jellyfin?.connected) && videosAllowed.value);
