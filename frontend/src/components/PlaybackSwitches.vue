<script setup lang="ts">
import { computed } from "vue";

import { showFurigana } from "../furigana";
import { playback, togglePlayback, type PlaybackSettings } from "../playback";
import { easyFirst, saveEasyFirst } from "../settings";

/** Schalter über der Lernkarte. Die für die Szene gibt es nur mit verknüpftem Jellyfin. */
const props = defineProps<{ scenes: boolean }>();

const sceneSwitches: { key: keyof PlaybackSettings; label: string; hint: string }[] = [
  { key: "autoplay", label: "Autoplay", hint: "Play the scene as soon as a card appears" },
  { key: "video", label: "Video", hint: "Show the scene on the card" },
  { key: "audioOnly", label: "Audio only", hint: "Play just the sound of the scene" },
];

const switches = computed(() => [
  ...(props.scenes ? sceneSwitches.map((entry) => ({ ...entry, on: playback.value[entry.key], toggle: () => togglePlayback(entry.key) })) : []),
  {
    key: "furigana",
    label: "Furigana",
    hint: "Show readings above kanji, also before the answer",
    on: showFurigana.value,
    toggle: () => (showFurigana.value = !showFurigana.value),
  },
  {
    key: "easyFirst",
    label: "Easy words first",
    hint: "New words by JLPT level, N5 first, instead of in the order of the series",
    on: easyFirst.value,
    toggle: () => saveEasyFirst(!easyFirst.value),
  },
]);

function press(toggle: () => void, event: MouseEvent) {
  toggle();
  // Nach einem Mausklick soll die Leertaste wieder die Karte aufdecken, nicht den Schalter umlegen
  if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
}
</script>

<template>
  <div class="playback-switches" role="group" aria-label="Card options">
    <button
      v-for="{ key, label, hint, on, toggle } in switches"
      :key="key"
      type="button"
      role="switch"
      :aria-checked="on"
      :title="hint"
      @click="press(toggle, $event)"
    >
      <span class="switch-track" aria-hidden="true" />{{ label }}
    </button>
  </div>
</template>
