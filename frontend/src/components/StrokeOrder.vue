<script setup lang="ts">
import { computed, ref } from "vue";
import { t } from "../i18n";

/** Schreibt ein Kanji Strich für Strich und zeigt darunter jeden Schritt einzeln. Die Pfade kommen aus KanjiVG. */
const props = defineProps<{ character: string; strokes: string[] }>();

/** Sekunden je Strich */
const PACE = 0.6;
const run = ref(0);

/** Wo der Stift ansetzt: Jeder Pfad beginnt mit „M x,y“ */
const starts = computed(() =>
  props.strokes.map((path) => {
    const [x = 0, y = 0] = (path.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    return { x, y };
  }),
);
</script>

<template>
  <div class="stroke-order">
    <div class="stroke-main">
      <svg viewBox="0 0 109 109" role="img" :aria-label="t('Stroke order of {character}', { character })">
        <path class="stroke-guide" d="M54.5 4V105M4 54.5H105" />
        <path v-for="(path, i) in strokes" :key="`ghost-${i}`" class="stroke-ghost" :d="path" />
        <!-- Neuer Schlüssel: Die Animation beginnt von vorn -->
        <g :key="run">
          <path v-for="(path, i) in strokes" :key="i" class="stroke-drawn" :d="path" pathLength="1" :style="{ animationDelay: `${0.3 + i * PACE}s` }" />
        </g>
      </svg>
      <button type="button" class="play" @click="run++">▶ {{ t("Write again") }}</button>
    </div>
    <ol class="stroke-steps" aria-hidden="true">
      <li v-for="(_, step) in strokes" :key="step">
        <svg viewBox="0 0 109 109">
          <path v-for="(path, i) in strokes.slice(0, step + 1)" :key="i" :class="{ current: i === step }" :d="path" />
          <circle :cx="starts[step].x" :cy="starts[step].y" r="6" />
        </svg>
      </li>
    </ol>
  </div>
</template>
