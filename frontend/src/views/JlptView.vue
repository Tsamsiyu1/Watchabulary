<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type JlptLevelStats, type JlptVocabularyItem } from "../api/client";
import VocabularyList from "../components/VocabularyList.vue";
import { levelName, levelsOf, levelTest } from "../languages";
import { learningLanguage, learningMode, refreshDueCounts } from "../settings";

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
        <RouterLink to="/" class="muted back">← Library</RouterLink>
        <h1>{{ test }} {{ name }}</h1>
        <nav class="jlpt-tabs" :aria-label="`${test} levels`">
          <RouterLink
            v-for="entry in levels"
            :key="entry"
            :to="{ name: 'jlpt', params: { level: entry } }"
            :class="['jlpt-badge', `jlpt-n${entry}`, { active: entry === level }]"
          >
            {{ levelName(learningLanguage, entry) }}
          </RouterLink>
        </nav>
        <p v-if="stats" class="muted">{{ stats.inMedia }} of {{ stats.listTotal }} words on the list appear in your media</p>
      </div>
      <div v-if="stats" class="stat">
        <strong>{{ Math.round(percent(stats.learned)) }}%</strong>
        <span class="muted">{{ stats.learned }} of {{ stats.inMedia }} learned</span>
        <div
          class="jlpt-bar"
          :title="`${stats.learned} learned · ${stats.learning} currently learning · ${stats.planned} in progress`"
        >
          <div class="segment learned" :style="{ width: `${percent(stats.learned)}%` }" />
          <div class="segment learning" :style="{ width: `${percent(stats.learning)}%` }" />
          <div class="segment planned" :style="{ width: `${percent(stats.planned)}%` }" />
        </div>
      </div>
    </div>

    <div v-if="stats?.inMedia" class="deck-bar card">
      <div>
        <strong>Vocabulary trainer</strong>
        <span class="muted">Learn the {{ name }} words from all your series, movies and books</span>
      </div>
      <div class="deck-actions">
        <RouterLink :to="{ name: 'review', query: { jlpt: level } }" class="button primary">Learn {{ name }} words</RouterLink>
      </div>
    </div>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <VocabularyList :key="level" :items="items" :loading="loading" filter="all" @changed="refresh" />
  </div>
</template>
