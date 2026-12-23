<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, type ServerStats } from "../api/client";
import { learningLanguages, levelName, levelTest } from "../languages";
import DayChart, { type ChartDay } from "./DayChart.vue";

/** Zahlen über alle Nutzer. Die eigenen stehen unter „Statistics“ in der Kopfzeile (StatsView). */
const ranges = [30, 90] as const;

const stats = ref<ServerStats | null>(null);
const error = ref("");
const range = ref<(typeof ranges)[number]>(30);

const count = (value: number) => value.toLocaleString("en-US");
const counted = (value: number, one: string, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
/** Abgerundet, damit 100 % erst dasteht, wenn nichts mehr fehlt. Mehrere Wörter können zum selben Eintrag gehören, daher die Grenze. */
const percent = (part: number, whole: number) => (whole ? Math.min(100, Math.floor((part / whole) * 100)) : 0);

/** Name der Art, Einheit darunter. Beim Film ist beides dasselbe. */
const typeNames: Record<string, [one: string, many: string, unit?: string]> = {
  anime: ["Anime", "Anime", "episode"],
  series: ["Series", "Series", "episode"],
  drama: ["Drama", "Dramas", "episode"],
  movie: ["Movie", "Movies"],
  book: ["Book", "Books", "chapter"],
};
const library = computed(() =>
  (stats.value?.library.types ?? []).map(({ type, titles, units }) => {
    const [one, many, unit] = typeNames[type] ?? [type, type, "episode"];
    return { type, name: titles === 1 ? one : many, titles, units: unit ? counted(units, unit) : "" };
  }),
);

/** Je Lernsprache, wie viele Wörter der Stufen in den Medien vorkommen. Ohne ein einziges Wort bleibt die Sprache weg. */
const coverage = computed(() =>
  learningLanguages
    .map((language) => {
      const rows = (language === "en" ? stats.value?.cefr : stats.value?.jlpt) ?? [];
      const sum = (key: "inMedia" | "listTotal") => rows.reduce((total, row) => total + row[key], 0);
      return {
        test: levelTest(language),
        inMedia: sum("inMedia"),
        listTotal: sum("listTotal"),
        rows: rows.map((row) => ({
          ...row,
          name: levelName(language, row.level),
          covered: percent(row.inMedia, row.listTotal),
          learnedWidth: percent(row.learned, row.listTotal),
          // Schmal genug, dass beide Teile zusammen nie über den Balken hinausgehen
          seenWidth: percent(row.inMedia, row.listTotal) - percent(row.learned, row.listTotal),
        })),
      };
    })
    .filter((entry) => entry.inMedia > 0),
);

const history = computed(() => stats.value?.learning.history.slice(-range.value) ?? []);
const reviews = computed(() => history.value.reduce((sum, day) => sum + day.reviews, 0));
const reviewDays = computed<ChartDay[]>(() =>
  history.value.map((day, index) => ({
    date: day.date,
    name: index === history.value.length - 1 ? "Today" : undefined,
    values: [day.reviews],
    details: [day.learners, day.newWords, day.reviews ? `${Math.round((day.remembered / day.reviews) * 100)}%` : "–"],
  })),
);

onMounted(async () => {
  try {
    stats.value = await api.serverStats();
  } catch (reason) {
    error.value = (reason as Error).message;
  }
});
</script>

<template>
  <div class="stats">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!stats" class="muted">Loading …</p>
    <template v-if="stats">
      <dl class="stat-tiles">
        <div class="card">
          <dt>Words</dt>
          <dd>{{ count(stats.vocabulary.words) }}</dd>
          <p class="muted">in {{ counted(stats.vocabulary.forms, "form") }}</p>
          <p v-if="stats.vocabulary.withoutMeaning">
            <RouterLink :to="{ name: 'settings', params: { section: 'words' } }" class="text-link">{{ count(stats.vocabulary.withoutMeaning) }} without a meaning</RouterLink>
          </p>
        </div>
        <div class="card">
          <dt>Words learned</dt>
          <dd>{{ count(stats.vocabulary.learned) }}</dd>
          <p class="muted">by at least one user, {{ count(stats.vocabulary.learning) }} more being learned</p>
        </div>
        <div class="card">
          <dt>Active learners</dt>
          <dd>{{ count(stats.learning.activeLast7Days) }}<span class="stat-of"> of {{ count(stats.learning.users) }}</span></dd>
          <p class="muted">in the last 7 days, {{ count(stats.learning.activeLast30Days) }} in the last 30</p>
        </div>
      </dl>

      <section class="card">
        <div class="stats-head">
          <h2>Reviews per day</h2>
          <div class="segmented" role="group" aria-label="Period">
            <button v-for="option in ranges" :key="option" type="button" :class="{ active: range === option }" :aria-pressed="range === option" @click="range = option">
              {{ option }} days
            </button>
          </div>
        </div>
        <p v-if="!stats.learning.totalReviews" class="muted">Nobody has reviewed a word yet.</p>
        <template v-else>
          <p class="muted hint">
            All users together: {{ count(reviews) }} in {{ range }} days, {{ count(Math.round(reviews / range)) }} per day on average, {{ count(stats.learning.totalReviews) }} since the start
          </p>
          <DayChart label="Reviews per day" :series="[{ name: 'Reviews', color: 'var(--known)' }]" :days="reviewDays" :details="['Learners', 'New words', 'Remembered']" from-end />
        </template>
      </section>

      <section v-for="entry in coverage" :key="entry.test" class="card jlpt-overview server-jlpt">
        <h2>{{ entry.test }} coverage</h2>
        <p class="muted hint">
          {{ count(entry.inMedia) }} of {{ count(entry.listTotal) }} words on the {{ entry.test }} lists appear in your media ({{ percent(entry.inMedia, entry.listTotal) }}%).
        </p>
        <ul>
          <li v-for="row in entry.rows" :key="row.level">
            <span :class="['jlpt-badge', `jlpt-n${row.level}`]">{{ row.name }}</span>
            <div class="jlpt-bar" :title="`${count(row.learned)} learned by at least one user · ${count(row.inMedia)} appear in your media · ${count(row.listTotal)} on the list`">
              <div class="segment learned" :style="{ width: `${row.learnedWidth}%` }" />
              <div class="segment seen" :style="{ width: `${row.seenWidth}%` }" />
            </div>
            <span class="jlpt-count"><strong>{{ row.covered }}%</strong></span>
            <span class="jlpt-count muted">{{ count(row.inMedia) }} / {{ count(row.listTotal) }}</span>
          </li>
        </ul>
        <ul class="jlpt-legend" aria-label="Colors">
          <li><span class="swatch learned" aria-hidden="true" />Learned by at least one user</li>
          <li><span class="swatch seen" aria-hidden="true" />In your media</li>
          <li><span class="swatch" aria-hidden="true" />Not in your media</li>
        </ul>
      </section>

      <section class="card">
        <h2>Library</h2>
        <p v-if="!library.length" class="muted">Nothing imported yet.</p>
        <dl v-else class="library-counts">
          <div v-for="entry in library" :key="entry.type">
            <dt>{{ entry.name }}</dt>
            <dd>{{ count(entry.titles) }}<span v-if="entry.units" class="muted"> · {{ entry.units }}</span></dd>
          </div>
          <div>
            <dt>Lines of text</dt>
            <dd>{{ count(stats.library.lines) }}</dd>
          </div>
        </dl>
      </section>
    </template>
  </div>
</template>
