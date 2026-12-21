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
    <h2>JLPT</h2>
    <ul>
      <li v-for="row in rows" :key="row.level">
        <span :class="['jlpt-badge', `jlpt-n${row.level}`]">N{{ row.level }}</span>
        <div
          class="jlpt-bar"
          :title="`${row.learned} gelernt · ${row.learning} in Arbeit · ${row.inMedia} kommen in deinen Medien vor · ${row.listTotal} auf der Liste`"
        >
          <div class="segment learned" :style="{ width: `${row.learnedPct}%` }" />
          <div class="segment learning" :style="{ width: `${row.learningPct}%` }" />
          <div class="segment seen" :style="{ width: `${row.seenPct}%` }" />
        </div>
        <span class="jlpt-count">
          <strong>{{ row.learned }}</strong><span class="muted"> / {{ row.listTotal }}</span>
        </span>
      </li>
    </ul>
    <p class="muted hint">
      Gelernt von der jeweiligen JLPT-Liste. Hellgrau: kommt in deinen Medien vor, noch nicht gelernt.
    </p>
  </div>
</template>
