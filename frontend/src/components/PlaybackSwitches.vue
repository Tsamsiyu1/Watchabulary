<script setup lang="ts">
import { playback, togglePlayback, type PlaybackSettings } from "../playback";

const switches: { key: keyof PlaybackSettings; label: string; hint: string }[] = [
  { key: "autoplay", label: "Autoplay", hint: "Play the scene as soon as a card appears" },
  { key: "video", label: "Video", hint: "Show the scene on the card" },
  { key: "audioOnly", label: "Audio only", hint: "Play just the sound of the scene" },
];

function toggle(key: keyof PlaybackSettings, event: MouseEvent) {
  togglePlayback(key);
  // Nach einem Mausklick soll die Leertaste wieder die Karte aufdecken, nicht den Schalter umlegen
  if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
}
</script>

<template>
  <div class="playback-switches" role="group" aria-label="Scene playback">
    <button
      v-for="{ key, label, hint } in switches"
      :key="key"
      type="button"
      role="switch"
      :aria-checked="playback[key]"
      :title="hint"
      @click="toggle(key, $event)"
    >
      <span class="switch-track" aria-hidden="true" />{{ label }}
    </button>
  </div>
</template>
