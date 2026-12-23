<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";

import type { Theme, ThemeColors } from "../api/client";
import { progressPositions, saveProgressPositions } from "../settings";
import { previewTheme, resetTheme, saveTheme, theme, themeColors } from "../theme";
import { t, type MessageKey } from "../i18n";

const options: { value: Theme; label: MessageKey }[] = [
  { value: "system", label: "Same as device" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "custom", label: "Own colors" },
];

const presets: (ThemeColors & { label: MessageKey })[] = [
  { label: "Sakura", background: "#fdeef2", accent: "#be185d" },
  { label: "Matcha", background: "#eef4e6", accent: "#4d7c0f" },
  { label: "Sepia", background: "#f3e9d7", accent: "#92400e" },
  { label: "Ocean", background: "#0f2233", accent: "#22d3ee" },
  { label: "Night", background: "#1a1528", accent: "#a78bfa" },
  { label: "Black", background: "#000000", accent: "#f97316" },
];

const error = ref<string | null>(null);
/** Vorschau aus dem Farbwähler, die noch nicht gespeichert ist */
let unsaved = false;

async function save(value: Theme, colors: ThemeColors = themeColors.value) {
  error.value = null;
  unsaved = false;
  try {
    await saveTheme(value, { background: colors.background, accent: colors.accent });
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function saveBars(value: boolean) {
  error.value = null;
  try {
    await saveProgressPositions(value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const picked = (part: keyof ThemeColors, event: Event) => ({ ...themeColors.value, [part]: (event.target as HTMLInputElement).value });

function preview(part: keyof ThemeColors, event: Event) {
  unsaved = true;
  previewTheme("custom", picked(part, event));
}

const isPreset = (preset: ThemeColors) => preset.background === themeColors.value.background && preset.accent === themeColors.value.accent;

onBeforeUnmount(() => {
  if (unsaved) resetTheme();
});
</script>

<template>
  <section class="card">
    <h2>{{ t("Appearance") }}</h2>
    <div class="theme-options" role="group" :aria-label="t('Appearance')">
      <button v-for="option in options" :key="option.value" type="button" :aria-pressed="theme === option.value" @click="save(option.value)">
        {{ t(option.label) }}
      </button>
    </div>

    <template v-if="theme === 'custom'">
      <h3>{{ t("Styles") }}</h3>
      <div class="theme-options" role="group" :aria-label="t('Styles')">
        <button v-for="preset in presets" :key="preset.label" type="button" :aria-pressed="isPreset(preset)" @click="save('custom', preset)">
          <span class="theme-sample" :style="{ background: `linear-gradient(135deg, ${preset.background} 50%, ${preset.accent} 50%)` }" />
          {{ t(preset.label) }}
        </button>
      </div>

      <h3>{{ t("Your colors") }}</h3>
      <div class="stack theme-colors">
        <label>
          {{ t("Background") }}
          <input type="color" :value="themeColors.background" @input="preview('background', $event)" @change="save('custom', picked('background', $event))" />
        </label>
        <label>
          {{ t("Accent") }}
          <input type="color" :value="themeColors.accent" @input="preview('accent', $event)" @change="save('custom', picked('accent', $event))" />
        </label>
      </div>
      <p class="muted">{{ t("Text adjusts by itself so it stays readable. The colors of the learning stages stay the same in every style.") }}</p>
    </template>

    <h3>{{ t("Progress bars") }}</h3>
    <div class="theme-options" role="group" :aria-label="t('Progress bars')">
      <button type="button" :aria-pressed="progressPositions" @click="saveBars(true)">{{ t("Where the words are") }}</button>
      <button type="button" :aria-pressed="!progressPositions" @click="saveBars(false)">{{ t("Filled from the left") }}</button>
    </div>
    <p class="muted">{{ t("Shows the words you learn at the point in the episode, movie or book where they appear.") }}</p>

    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>
