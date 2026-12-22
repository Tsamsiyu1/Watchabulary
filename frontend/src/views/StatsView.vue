<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import { api, type LearningStats } from "../api/client";
import DayChart, { type ChartDay } from "../components/DayChart.vue";
import { learningMode, newCardsPerDay } from "../settings";

const ranges = [30, 90] as const;

const stats = ref<LearningStats | null>(null);
const error = ref("");
const range = ref<(typeof ranges)[number]>(30);

const reviewSeries = [{ name: "Reviews", color: "var(--known)" }];
/** Dieselben Begriffe und Farben wie in der JLPT-Übersicht */
const forecastSeries = [
  { name: "Learned", color: "var(--learned)" },
  { name: "Currently learning", color: "var(--learning)" },
];

const history = computed(() => stats.value?.history.slice(-range.value) ?? []);
const reviewDays = computed<ChartDay[]>(() =>
  history.value.map((day, index) => ({
    date: day.date,
    name: index === history.value.length - 1 ? "Today" : undefined,
    values: [day.reviews],
    details: [day.newWords, day.reviews ? `${Math.round((day.remembered / day.reviews) * 100)}%` : "–"],
  })),
);
const average = computed(() => Math.round(history.value.reduce((sum, day) => sum + day.reviews, 0) / (history.value.length || 1)));

const forecastDays = computed<ChartDay[]>(() =>
  (stats.value?.forecast ?? []).map((day, index) => ({
    date: day.date,
    name: index === 0 ? "Today" : undefined,
    values: [day.learned, day.learning],
  })),
);
const forecastTotal = computed(() => forecastDays.value.reduce((sum, day) => sum + day.values[0] + day.values[1], 0));

const today = computed(() => stats.value?.history.at(-1)?.reviews ?? 0);
const count = (value: number) => value.toLocaleString("en-US");
const days = (value: number) => `${count(value)} ${value === 1 ? "day" : "days"}`;

async function load() {
  try {
    stats.value = await api.learningStats();
    error.value = "";
  } catch (reason) {
    error.value = (reason as Error).message;
  }
}

// Die Vorschau gilt für den eingestellten Lernmodus
watch(learningMode, load);
onMounted(load);
</script>

<template>
  <div class="stats">
    <h1>Statistics</h1>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!stats" class="muted">Loading …</p>
    <template v-if="stats">
      <dl class="stat-tiles">
        <div class="card">
          <dt>Current streak</dt>
          <dd>{{ days(stats.streak.current) }}</dd>
          <p class="muted">
            {{ stats.streak.today ? "You have reviewed today." : stats.streak.current ? "Review today to keep it." : "Review today to start one." }}
          </p>
        </div>
        <div class="card">
          <dt>Longest streak</dt>
          <dd>{{ days(stats.streak.longest) }}</dd>
          <p class="muted">{{ days(stats.daysLearned) }} with reviews in total</p>
        </div>
        <div class="card">
          <dt>Reviews today</dt>
          <dd>{{ count(today) }}</dd>
          <p class="muted">{{ count(stats.totalReviews) }} in total</p>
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
        <p v-if="!stats.totalReviews" class="muted">
          No reviews yet. <RouterLink :to="{ name: 'review' }" class="text-link">Start your first review</RouterLink>
        </p>
        <template v-else>
          <p class="muted hint">{{ count(average) }} per day on average</p>
          <DayChart label="Reviews per day" :series="reviewSeries" :days="reviewDays" :details="['New words', 'Remembered']" from-end />
        </template>
      </section>

      <section class="card">
        <h2>Coming up</h2>
        <p v-if="!forecastTotal" class="muted">Nothing is due in the next {{ stats.forecast.length }} days.</p>
        <template v-else>
          <p class="muted hint">
            {{ count(forecastTotal) }} {{ forecastTotal === 1 ? "review" : "reviews" }} due in the next {{ stats.forecast.length }} days. Overdue ones count as today.
            <template v-if="newCardsPerDay">New words come on top, up to {{ newCardsPerDay }} per day.</template>
          </p>
          <DayChart label="Reviews due in the next days" :series="forecastSeries" :days="forecastDays" />
        </template>
      </section>
    </template>
  </div>
</template>
