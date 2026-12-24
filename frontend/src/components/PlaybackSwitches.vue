<script setup lang="ts">
import { computed } from "vue";

import { showFurigana } from "../furigana";
import { learningLanguage } from "../settings";
import { playback, togglePlayback, type PlaybackSettings } from "../playback";
import { t, type MessageKey } from "../i18n";

/** Schalter für die Lernkarte, jeder mit einer kurzen Erklärung. Die für die Szene gibt es nur mit verknüpftem Jellyfin. */
const props = defineProps<{ scenes: boolean }>();

const sceneSwitches: { key: keyof PlaybackSettings; label: MessageKey; hint: MessageKey }[] = [
  { key: "autoplay", label: "Autoplay", hint: "Play the scene as soon as a card appears" },
  { key: "video", label: "Video", hint: "Show the scene on the card" },
  { key: "audioOnly", label: "Audio only", hint: "Play just the sound of the scene" },
  { key: "listening", label: "Listening", hint: "Hear the scene first and see the text only with the answer" },
];

const typingSwitch = computed(() => ({
  key: "typing",
  label: t("Fill the gap"),
  hint: t("Type the missing word of the sentence yourself"),
  on: playback.value.typing,
  toggle: () => togglePlayback("typing"),
}));

const furiganaSwitch = computed(() => ({
  key: "furigana",
  label: t("Furigana"),
  hint: t("Show readings above kanji, also before the answer"),
  on: showFurigana.value,
  toggle: () => (showFurigana.value = !showFurigana.value),
}));

const switches = computed(() => [
  ...(props.scenes ? sceneSwitches.map((entry) => ({ ...entry, label: t(entry.label), hint: t(entry.hint), on: playback.value[entry.key], toggle: () => togglePlayback(entry.key) })) : []),
  typingSwitch.value,
  // Nur Kanji haben eine Lesung
  ...(learningLanguage.value === "ja" ? [furiganaSwitch.value] : []),
]);

</script>

<template>
  <div class="playback-switches" role="group" :aria-label="t('Card options')">
    <button
      v-for="{ key, label, hint, on, toggle } in switches"
      :key="key"
      type="button"
      role="switch"
      :aria-checked="on"
      @click="toggle"
    >
      <span class="switch-track" aria-hidden="true" />
      <span>{{ label }}<small class="muted">{{ hint }}</small></span>
    </button>
  </div>
</template>
