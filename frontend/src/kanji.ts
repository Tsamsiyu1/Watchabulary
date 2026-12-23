import { ref } from "vue";

/** Kanji im Fenster, das zuletzt geöffnete am Ende. Davor stehen die, zu denen „zurück“ führt. */
export const kanjiTrail = ref<string[]>([]);

export function openKanji(character: string) {
  if (kanjiTrail.value.at(-1) !== character) kanjiTrail.value = [...kanjiTrail.value, character];
}

export function previousKanji() {
  kanjiTrail.value = kanjiTrail.value.slice(0, -1);
}

export function closeKanji() {
  kanjiTrail.value = [];
}

/** Die Kanji eines Worts, jedes einmal */
export const kanjiIn = (text: string) => [...new Set(text.match(/\p{Unified_Ideograph}/gu) ?? [])];
