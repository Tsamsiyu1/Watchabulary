<script setup lang="ts">
import { computed } from "vue";

import type { JlptLevelStats } from "../api/client";

const props = defineProps<{ stats: JlptLevelStats[] }>();

const rows = computed(() =>
  props.stats.map((row) => ({
    ...row,
    learnedPct: row.listTotal ? (row.learned / row.listTotal) * 100 : 0,
    learningPct: row.listTotal ? (row.learning / row.listTotal) * 100 : 0,
    // Anteil der Liste, der in deinen Medien vorkommt (noch nicht gelernt)
    seenPct: row.listTotal ? (Math.max(0, row.inMedia - row.learned - row.learning) / row.listTotal) * 100 : 0,
  })),
);
</script>

<template>
  <div class="card jlpt-overview">
    <div class="jlpt-head">
      <h2>JLPT</h2>
      <RouterLink v-if="rows.some((row) => row.inMedia)" :to="{ name: 'review', query: { jlpt: 'all' } }" class="button small">Learn all</RouterLink>
    </div>
    <ul>
      <li v-for="row in rows" :key="row.level">
        <span :class="['jlpt-badge', `jlpt-n${row.level}`]">N{{ row.level }}</span>
        <div
          class="jlpt-bar"
          :title="`${row.learned} learned · ${row.learning} in progress · ${row.inMedia} appear in your media · ${row.listTotal} on the list`"
        >
          <div class="segment learned" :style="{ width: `${row.learnedPct}%` }" />
          <div class="segment learning" :style="{ width: `${row.learningPct}%` }" />
          <div class="segment seen" :style="{ width: `${row.seenPct}%` }" />
        </div>
        <span class="jlpt-count">
          <strong>{{ row.learned }}</strong><span class="muted"> / {{ row.listTotal }}</span>
        </span>
        <RouterLink
          v-if="row.inMedia"
          :to="{ name: 'review', query: { jlpt: row.level } }"
          class="button small"
          :aria-label="`Learn N${row.level} words`"
          :title="`Learn the N${row.level} words that appear in your series`"
        >
          Learn
        </RouterLink>
      </li>
    </ul>
    <ul class="jlpt-legend" aria-label="Colors">
      <li><span class="swatch learned" aria-hidden="true" />Learned</li>
      <li><span class="swatch learning" aria-hidden="true" />In progress</li>
      <li><span class="swatch seen" aria-hidden="true" />In your media, not learned yet</li>
      <li><span class="swatch" aria-hidden="true" />Not in your media</li>
    </ul>
    <p class="muted hint">“Learn” takes words from all series and movies.</p>
  </div>
</template>
