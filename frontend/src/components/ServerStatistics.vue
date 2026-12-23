<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { countLabel, api, type ServerStats } from "../api/client";
import { learningLanguages, levelName, levelTest } from "../languages";
import DayChart, { type ChartDay } from "./DayChart.vue";
import { formatNumber, formatPercent, t, type MessageKey } from "../i18n";

/** Zahlen über alle Nutzer. Die eigenen stehen unter „Statistics“ in der Kopfzeile (StatsView). */
const ranges = [30, 90] as const;

const stats = ref<ServerStats | null>(null);
const error = ref("");
const range = ref<(typeof ranges)[number]>(30);

/** Abgerundet, damit 100 % erst dasteht, wenn nichts mehr fehlt. Mehrere Wörter können zum selben Eintrag gehören, daher die Grenze. */
const percent = (part: number, whole: number) => (whole ? Math.min(100, Math.floor((part / whole) * 100)) : 0);

/** Name der Art, Einheit darunter. Beim Film ist beides dasselbe. */
const typeNames: Record<string, [name: MessageKey, unit?: "episode" | "chapter"]> = {
  anime: ["Anime", "episode"],
  series: ["Series", "episode"],
  drama: ["Drama|Dramas", "episode"],
  movie: ["Movie|Movies"],
  book: ["Book|Books", "chapter"],
};
const library = computed(() =>
  (stats.value?.library.types ?? []).map(({ type, titles, units }) => {
    const [name, unit] = typeNames[type] ?? [null, "episode"];
    return { type, name: name ? t(name, { n: titles }) : type, titles, units: unit ? countLabel(units, unit) : "" };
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
    name: index === history.value.length - 1 ? t("Today") : undefined,
    values: [day.reviews],
    details: [day.learners, day.newWords, day.reviews ? formatPercent(Math.round((day.remembered / day.reviews) * 100)) : "–"],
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
    <p v-else-if="!stats" class="muted">{{ t("Loading …") }}</p>
    <template v-if="stats">
      <dl class="stat-tiles">
        <div class="card">
          <dt>{{ t("Words") }}</dt>
          <dd>{{ formatNumber(stats.vocabulary.words) }}</dd>
          <p class="muted">{{ t("in {n} form|in {n} forms", { n: stats.vocabulary.forms }) }}</p>
          <p v-if="stats.vocabulary.withoutMeaning">
            <RouterLink :to="{ name: 'settings', params: { section: 'words' } }" class="text-link">{{ t("{withoutMeaning} without a meaning", { withoutMeaning: stats.vocabulary.withoutMeaning }) }}</RouterLink>
          </p>
        </div>
        <div class="card">
          <dt>{{ t("Words learned") }}</dt>
          <dd>{{ formatNumber(stats.vocabulary.learned) }}</dd>
          <p class="muted">{{ t("by at least one user, {learning} more being learned", { learning: stats.vocabulary.learning }) }}</p>
        </div>
        <div class="card">
          <dt>{{ t("Active learners") }}</dt>
          <dd>{{ formatNumber(stats.learning.activeLast7Days) }}<span class="stat-of"> {{ t("of {users}", { users: stats.learning.users }) }}</span></dd>
          <p class="muted">{{ t("in the last 7 days, {activeLast30Days} in the last 30", { activeLast30Days: stats.learning.activeLast30Days }) }}</p>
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
        <p v-if="!stats.learning.totalReviews" class="muted">{{ t("Nobody has reviewed a word yet.") }}</p>
        <template v-else>
          <p class="muted hint">
            {{ t("All users together: {reviews} in {range} days, {average} per day on average, {totalReviews} since the start", { reviews, range, average: Math.round(reviews / range), totalReviews: stats.learning.totalReviews }) }}
          </p>
          <DayChart :label="t('Reviews per day')" :series="[{ name: t('Reviews'), color: 'var(--known)' }]" :days="reviewDays" :details="[t('Learners'), t('New words'), t('Remembered')]" from-end />
        </template>
      </section>

      <section v-for="entry in coverage" :key="entry.test" class="card jlpt-overview server-jlpt">
        <h2>{{ t("{test} coverage", { test: entry.test }) }}</h2>
        <p class="muted hint">
          {{ t("{inMedia} of {listTotal} words on the {test} lists appear in your media ({percent}%).", { inMedia: entry.inMedia, listTotal: entry.listTotal, test: entry.test, percent: percent(entry.inMedia, entry.listTotal) }) }}
        </p>
        <ul>
          <li v-for="row in entry.rows" :key="row.level">
            <span :class="['jlpt-badge', `jlpt-n${row.level}`]">{{ row.name }}</span>
            <div class="jlpt-bar" :title="t('{learned} learned by at least one user · {inMedia} appear in your media · {listTotal} on the list', { learned: row.learned, inMedia: row.inMedia, listTotal: row.listTotal })">
              <div class="segment learned" :style="{ width: `${row.learnedWidth}%` }" />
              <div class="segment seen" :style="{ width: `${row.seenWidth}%` }" />
            </div>
            <span class="jlpt-count"><strong>{{ formatPercent(row.covered) }}</strong></span>
            <span class="jlpt-count muted">{{ formatNumber(row.inMedia) }} / {{ formatNumber(row.listTotal) }}</span>
          </li>
        </ul>
        <ul class="jlpt-legend" :aria-label="t('Colors')">
          <li><span class="swatch learned" aria-hidden="true" />{{ t("Learned by at least one user") }}</li>
          <li><span class="swatch seen" aria-hidden="true" />{{ t("In your media") }}</li>
          <li><span class="swatch" aria-hidden="true" />{{ t("Not in your media") }}</li>
        </ul>
      </section>

      <section class="card">
        <h2>{{ t("Library") }}</h2>
        <p v-if="!library.length" class="muted">{{ t("Nothing imported yet.") }}</p>
        <dl v-else class="library-counts">
          <div v-for="entry in library" :key="entry.type">
            <dt>{{ entry.name }}</dt>
            <dd>{{ formatNumber(entry.titles) }}<span v-if="entry.units" class="muted"> · {{ entry.units }}</span></dd>
          </div>
          <div>
            <dt>{{ t("Lines of text") }}</dt>
            <dd>{{ formatNumber(stats.library.lines) }}</dd>
          </div>
        </dl>
      </section>
    </template>
  </div>
</template>
