<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import { countLabel, api, type LearningStats } from "../api/client";
import DayChart, { type ChartDay } from "../components/DayChart.vue";
import { learningMode, newCardsPerDay } from "../settings";
import TextWith from "../components/TextWith.vue";
import { formatNumber, formatPercent, t } from "../i18n";

const ranges = [30, 90] as const;

const stats = ref<LearningStats | null>(null);
const error = ref("");
const range = ref<(typeof ranges)[number]>(30);

const reviewSeries = computed(() => [{ name: t("Reviews"), color: "var(--known)" }]);
/** Dieselben Begriffe und Farben wie in der JLPT-Übersicht */
const forecastSeries = computed(() => [
  { name: t("Learned"), color: "var(--learned)" },
  { name: t("Currently learning"), color: "var(--learning)" },
]);

const history = computed(() => stats.value?.history.slice(-range.value) ?? []);
const reviewDays = computed<ChartDay[]>(() =>
  history.value.map((day, index) => ({
    date: day.date,
    name: index === history.value.length - 1 ? t("Today") : undefined,
    values: [day.reviews],
    details: [day.newWords, day.reviews ? formatPercent(Math.round((day.remembered / day.reviews) * 100)) : "–"],
  })),
);
const average = computed(() => Math.round(history.value.reduce((sum, day) => sum + day.reviews, 0) / (history.value.length || 1)));

const forecastDays = computed<ChartDay[]>(() =>
  (stats.value?.forecast ?? []).map((day, index) => ({
    date: day.date,
    name: index === 0 ? t("Today") : undefined,
    values: [day.learned, day.learning],
  })),
);
const forecastTotal = computed(() => forecastDays.value.reduce((sum, day) => sum + day.values[0] + day.values[1], 0));

const today = computed(() => stats.value?.history.at(-1)?.reviews ?? 0);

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
    <h1>{{ t("Statistics") }}</h1>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!stats" class="muted">{{ t("Loading …") }}</p>
    <template v-if="stats">
      <dl class="stat-tiles">
        <div class="card">
          <dt>{{ t("Current streak") }}</dt>
          <dd>{{ countLabel(stats.streak.current, "day") }}</dd>
          <p class="muted">
            {{ stats.streak.today ? t("You have reviewed today.") : stats.streak.current ? t("Review today to keep it.") : t("Review today to start one.") }}
          </p>
        </div>
        <div class="card">
          <dt>{{ t("Longest streak") }}</dt>
          <dd>{{ countLabel(stats.streak.longest, "day") }}</dd>
          <p class="muted">{{ t("{n} day with reviews in total|{n} days with reviews in total", { n: stats.daysLearned }) }}</p>
        </div>
        <div class="card">
          <dt>{{ t("Reviews today") }}</dt>
          <dd>{{ formatNumber(today) }}</dd>
          <p class="muted">{{ t("{totalReviews} in total", { totalReviews: stats.totalReviews }) }}</p>
        </div>
      </dl>

      <section class="card">
        <div class="stats-head">
          <h2>{{ t("Reviews per day") }}</h2>
          <div class="segmented" role="group" :aria-label="t('Period')">
            <button v-for="option in ranges" :key="option" type="button" :class="{ active: range === option }" :aria-pressed="range === option" @click="range = option">
              {{ countLabel(option, "day") }}
            </button>
          </div>
        </div>
        <p v-if="!stats.totalReviews" class="muted">
          <TextWith text="No reviews yet. {link}"><template #link><RouterLink :to="{ name: 'review' }" class="text-link">{{ t("Start your first review") }}</RouterLink></template></TextWith>
        </p>
        <template v-else>
          <p class="muted hint">{{ t("{average} per day on average", { average }) }}</p>
          <DayChart :label="t('Reviews per day')" :series="reviewSeries" :days="reviewDays" :details="[t('New words'), t('Remembered')]" from-end />
        </template>
      </section>

      <section class="card">
        <h2>{{ t("Coming up") }}</h2>
        <p v-if="!forecastTotal" class="muted">{{ t("Nothing is due in the next {days} days.", { days: stats.forecast.length }) }}</p>
        <template v-else>
          <p class="muted hint">
            {{ t("{n} review due in the next {days} days. Overdue ones count as today.|{n} reviews due in the next {days} days. Overdue ones count as today.", { n: forecastTotal, days: stats.forecast.length }) }}
            <template v-if="newCardsPerDay">{{ t("New words come on top, up to {newCardsPerDay} per day.", { newCardsPerDay }) }}</template>
          </p>
          <DayChart :label="t('Reviews due in the next days')" :series="forecastSeries" :days="forecastDays" />
        </template>
      </section>
    </template>
  </div>
</template>
