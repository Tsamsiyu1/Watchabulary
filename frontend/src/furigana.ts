import { ref, watch } from "vue";

/** Lesungen über den Kanji beim Lernen, auch schon vor der Antwort. Gilt pro Gerät wie die Schalter der Wiedergabe. */
const STORAGE_KEY = "watchabulary.furigana";

function stored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export const showFurigana = ref(stored());

watch(showFurigana, (value) => {
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Ohne Speicher (z. B. privates Fenster) gilt die Einstellung nur bis zum Neuladen
  }
});
