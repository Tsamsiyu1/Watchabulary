<script setup lang="ts">
import { computed } from "vue";

import type { JlptLevelStats } from "../api/client";

import { levelName, levelTest } from "../languages";
import { learningLanguage } from "../settings";
import { t } from "../i18n";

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
      <RouterLink v-if="rows.some((row) => row.inMedia)" :to="{ name: 'review', query: { jlpt: 'all' } }" class="button small">{{ t("Learn all") }}</RouterLink>
    </div>
    <ul>
      <li v-for="row in rows" :key="row.level">
        <RouterLink
          :to="{ name: 'jlpt', params: { level: row.level } }"
          :class="['jlpt-badge', `jlpt-n${row.level}`]"
          :aria-label="t('{name} word list', { name: row.name })"
          :title="t('Show the {name} words in your media', { name: row.name })"
        >
          {{ row.name }}
        </RouterLink>
        <div
          class="jlpt-bar"
          :title="t('{learned} learned · {learning} currently learning · {planned} in progress · {inMedia} appear in your media · {listTotal} on the list', { learned: row.learned, learning: row.learning, planned: row.planned, inMedia: row.inMedia, listTotal: row.listTotal })"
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
          :aria-label="t('Learn {name} words', { name: row.name })"
          :title="t('Learn the {name} words that appear in your series', { name: row.name })"
        >
          {{ t("Learn") }}
        </RouterLink>
      </li>
    </ul>
    <ul class="jlpt-legend" :aria-label="t('Colors')">
      <li :title="t('Marked as learned by you, or not due again for at least 3 months')"><span class="swatch learned" aria-hidden="true" />{{ t("Learned") }}</li>
      <li :title="t('Reviewed before, due again within 3 months')"><span class="swatch learning" aria-hidden="true" />{{ t("Currently learning") }}</li>
      <li :title="t('Picked for learning, not reviewed yet')"><span class="swatch planned" aria-hidden="true" />{{ t("In progress") }}</li>
      <li><span class="swatch seen" aria-hidden="true" />{{ t("In your media, not picked yet") }}</li>
      <li><span class="swatch" aria-hidden="true" />{{ t("Not in your media") }}</li>
    </ul>
    <p class="muted hint">{{ t("Click {first} to {last} for the word list. “Learn” takes words from all series, movies and books.", { first: rows[0]?.name ?? "", last: rows.at(-1)?.name ?? "" }) }}</p>
  </div>
</template>
