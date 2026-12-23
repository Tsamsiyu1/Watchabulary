<script setup lang="ts">
import { computed } from "vue";

import type { JlptLevelStats } from "../api/client";

import { levelName, levelTest } from "../languages";
import { learningLanguage } from "../settings";

const props = defineProps<{ stats: JlptLevelStats[] }>();

const rows = computed(() =>
  props.stats.map((row) => ({
    ...row,
    name: levelName(learningLanguage.value, row.level),
    learnedPct: row.listTotal ? (row.learned / row.listTotal) * 100 : 0,
    learningPct: row.listTotal ? (row.learning / row.listTotal) * 100 : 0,
    plannedPct: row.listTotal ? (row.planned / row.listTotal) * 100 : 0,
    // Anteil der Liste, der in deinen Medien vorkommt (noch nicht gelernt)
    seenPct: row.listTotal ? (Math.max(0, row.inMedia - row.learned - row.learning - row.planned) / row.listTotal) * 100 : 0,
  })),
);
</script>

<template>
  <div class="card jlpt-overview">
    <div class="jlpt-head">
      <h2>{{ levelTest(learningLanguage) }}</h2>
      <RouterLink v-if="rows.some((row) => row.inMedia)" :to="{ name: 'review', query: { jlpt: 'all' } }" class="button small">Learn all</RouterLink>
    </div>
    <ul>
      <li v-for="row in rows" :key="row.level">
        <RouterLink
          :to="{ name: 'jlpt', params: { level: row.level } }"
          :class="['jlpt-badge', `jlpt-n${row.level}`]"
          :aria-label="`${row.name} word list`"
          :title="`Show the ${row.name} words in your media`"
        >
          {{ row.name }}
        </RouterLink>
        <div
          class="jlpt-bar"
          :title="`${row.learned} learned · ${row.learning} currently learning · ${row.planned} in progress · ${row.inMedia} appear in your media · ${row.listTotal} on the list`"
        >
          <div class="segment learned" :style="{ width: `${row.learnedPct}%` }" />
          <div class="segment learning" :style="{ width: `${row.learningPct}%` }" />
          <div class="segment planned" :style="{ width: `${row.plannedPct}%` }" />
          <div class="segment seen" :style="{ width: `${row.seenPct}%` }" />
        </div>
        <span class="jlpt-count">
          <strong>{{ row.learned }}</strong><span class="muted"> / {{ row.listTotal }}</span>
        </span>
        <RouterLink
          v-if="row.inMedia"
          :to="{ name: 'review', query: { jlpt: row.level } }"
          class="button small"
          :aria-label="`Learn ${row.name} words`"
          :title="`Learn the ${row.name} words that appear in your series`"
        >
          Learn
        </RouterLink>
      </li>
    </ul>
    <ul class="jlpt-legend" aria-label="Colors">
      <li title="Marked as learned by you, or not due again for at least 3 months"><span class="swatch learned" aria-hidden="true" />Learned</li>
      <li title="Reviewed before, due again within 3 months"><span class="swatch learning" aria-hidden="true" />Currently learning</li>
      <li title="Picked for learning, not reviewed yet"><span class="swatch planned" aria-hidden="true" />In progress</li>
      <li><span class="swatch seen" aria-hidden="true" />In your media, not picked yet</li>
      <li><span class="swatch" aria-hidden="true" />Not in your media</li>
    </ul>
    <p class="muted hint">Click {{ rows[0]?.name }} to {{ rows.at(-1)?.name }} for the word list. “Learn” takes words from all series, movies and books.</p>
  </div>
</template>
