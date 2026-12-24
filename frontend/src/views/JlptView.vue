<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type JlptLevelStats, type JlptVocabularyItem } from "../api/client";
import VocabularyList from "../components/VocabularyList.vue";
import { levelName, levelsOf, levelTest } from "../languages";
import { learningLanguage, learningMode, refreshDueCounts } from "../settings";
import { formatPercent, t } from "../i18n";

/** Alle Wörter einer Stufe (JLPT oder CEFR), die in den Serien und Filmen vorkommen. */
const props = defineProps<{ level: number }>();

const levels = computed(() => levelsOf(learningLanguage.value));
const name = computed(() => levelName(learningLanguage.value, props.level));
const test = computed(() => levelTest(learningLanguage.value));
const items = ref<JlptVocabularyItem[]>([]);
const stats = ref<JlptLevelStats | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

const percent = computed(() => (count: number) => (stats.value?.inMedia ? (count / stats.value.inMedia) * 100 : 0));

async function loadStats() {
  const level = props.level;
  const all = await api.jlptStats();
  if (level === props.level) stats.value = all.find((row) => row.level === level) ?? null;
}

async function load() {
  const { level } = props;
  loading.value = true;
  error.value = null;
  try {
    const [vocabulary] = await Promise.all([api.jlptVocabulary(level), loadStats()]);
    // Inzwischen eine andere Stufe gewählt
    if (level !== props.level) return;
    items.value = vocabulary.items;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
  loading.value = false;
}

const refresh = () => Promise.all([loadStats(), refreshDueCounts()]);

watch(() => [props.level, learningMode.value], load, { immediate: true });
</script>

<template>
  <div class="episode">
    <div class="episode-head">
      <div>
        <RouterLink to="/" class="muted back">← {{ t("Dashboard") }}</RouterLink>
        <h1>{{ test }} {{ name }}</h1>
        <nav class="jlpt-tabs" :aria-label="t('{test} levels', { test })">
          <RouterLink
            v-for="entry in levels"
            :key="entry"
            :to="{ name: 'jlpt', params: { level: entry } }"
            :class="['jlpt-badge', `jlpt-n${entry}`, { active: entry === level }]"
          >
            {{ levelName(learningLanguage, entry) }}
          </RouterLink>
        </nav>
        <p v-if="stats" class="muted">{{ t("{inMedia} of {listTotal} words on the list appear in your media", { inMedia: stats.inMedia, listTotal: stats.listTotal }) }}</p>
      </div>
      <div v-if="stats" class="stat">
        <strong>{{ formatPercent(Math.round(percent(stats.learned))) }}</strong>
        <span class="muted">{{ t("{learned} of {inMedia} learned", { learned: stats.learned, inMedia: stats.inMedia }) }}</span>
        <div
          class="jlpt-bar"
          :title="t('{learned} learned · {learning} currently learning · {planned} in progress', { learned: stats.learned, learning: stats.learning, planned: stats.planned })"
        >
          <div class="segment learned" :style="{ width: `${percent(stats.learned)}%` }" />
          <div class="segment learning" :style="{ width: `${percent(stats.learning)}%` }" />
          <div class="segment planned" :style="{ width: `${percent(stats.planned)}%` }" />
        </div>
      </div>
    </div>

    <div v-if="stats?.inMedia" class="deck-bar card">
      <div>
        <strong>{{ t("Vocabulary trainer") }}</strong>
        <span class="muted">{{ t("Learn the {name} words from all your series, movies and books", { name }) }}</span>
      </div>
      <div class="deck-actions">
        <RouterLink v-if="stats.learned + stats.learning" :to="{ name: 'brush-up', query: { jlpt: level } }" class="button">{{ t("Brush up") }}</RouterLink>
        <RouterLink :to="{ name: 'review', query: { jlpt: level } }" class="button primary">{{ t("Learn {name} words", { name }) }}</RouterLink>
      </div>
    </div>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <VocabularyList :key="level" :items="items" :loading="loading" filter="all" @changed="refresh" />
  </div>
</template>
