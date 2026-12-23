<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, countLabel, isBook, unitLabel, type RankedMedia, type RankedUnit } from "../api/client";
import { learningLanguage, learningMode } from "../settings";
import TextWith from "../components/TextWith.vue";
import { formatPercent, t, type MessageKey } from "../i18n";

/** Was man als Nächstes schauen oder lesen kann: alles Importierte, das Verständlichste zuerst. */
type Kind = "series" | "movies" | "books";
interface Entry {
  key: string;
  title: string;
  detail: string;
  posterUrl: string | null;
  to: { name: string; params: { id: number } };
  understood: number;
  total: number;
  percent: number;
  /** Nur bei mehreren Folgen */
  easiest: RankedUnit | null;
}

/** So viele Einträge zeigt die Liste auf einmal */
const PAGE = 50;
const kindLabels: Record<Kind, MessageKey> = { series: "Series", movies: "Movies", books: "Books" };

const media = ref<RankedMedia[] | null>(null);
const error = ref<string | null>(null);
const by = ref<"titles" | "episodes">("titles");
const kind = ref<Kind | "all">("all");
const shown = ref(PAGE);

const kindOf = (entry: RankedMedia): Kind => (isBook(entry) ? "books" : entry.units.every((unit) => unit.number === null) ? "movies" : "series");
const share = (item: { understood: number; total: number }) => item.understood / item.total;

const kinds = computed(() => (Object.keys(kindLabels) as Kind[]).filter((key) => media.value?.some((entry) => kindOf(entry) === key)));
const selected = computed(() => (media.value ?? []).filter((entry) => kind.value === "all" || kindOf(entry) === kind.value));

const titles = computed(() =>
  selected.value.map((entry): Entry => {
    const type = kindOf(entry);
    return {
      key: `title-${entry.id}`,
      title: entry.title,
      detail: type === "movies" ? "Movie" : [entry.author, countLabel(entry.units.length, type === "books" ? "chapter" : "episode")].filter(Boolean).join(" · "),
      posterUrl: entry.artwork.posterUrl,
      to: type === "movies" ? { name: "episode", params: { id: entry.units[0].id } } : { name: "series", params: { id: entry.id } },
      understood: entry.understood,
      total: entry.total,
      percent: entry.percent,
      easiest: entry.units.length > 1 ? entry.units.reduce((best, unit) => (share(unit) > share(best) ? unit : best)) : null,
    };
  }),
);
const episodes = computed(() =>
  selected.value
    .flatMap((entry) =>
      entry.units.map((unit): Entry => ({
        key: `unit-${unit.id}`,
        title: entry.title,
        detail: unitLabel(unit),
        posterUrl: entry.artwork.posterUrl,
        to: { name: "episode", params: { id: unit.id } },
        understood: unit.understood,
        total: unit.total,
        percent: unit.percent,
        easiest: null,
      })),
    )
    .sort((a, b) => share(b) - share(a)),
);
const entries = computed(() => (by.value === "titles" ? titles.value : episodes.value));
const hue = (title: string) => [...title].reduce((sum, ch) => sum + ch.codePointAt(0)!, 0) % 360;

async function load() {
  const mode = learningMode.value;
  try {
    const result = await api.upNext();
    // Inzwischen der andere Lernmodus
    if (mode !== learningMode.value) return;
    media.value = result;
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

watch(learningMode, load, { immediate: true });
watch([by, kind], () => (shown.value = PAGE));
</script>

<template>
  <div>
    <RouterLink to="/" class="back">← {{ t("Library") }}</RouterLink>
    <h1>{{ t("What’s next?") }}</h1>
    <p class="muted">{{ t("Sorted by how much you already understand, the easiest first. Every repetition of a word counts.") }}</p>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!media" class="muted">{{ t("Loading …") }}</p>
    <div v-else-if="!media.length" class="card empty">
      <p>{{ t("There is nothing to compare yet.") }}</p>
      <p class="muted">{{ t("Titles appear here once they contain words you can learn.") }}</p>
    </div>

    <template v-if="media?.length">
      <div class="next-filters">
        <div class="segmented" role="group" :aria-label="t('Sort titles or episodes')">
          <button type="button" :class="{ active: by === 'titles' }" :aria-pressed="by === 'titles'" @click="by = 'titles'">{{ t("Titles") }}</button>
          <button type="button" :class="{ active: by === 'episodes' }" :aria-pressed="by === 'episodes'" @click="by = 'episodes'">{{ t("Episodes") }}</button>
        </div>
        <div v-if="kinds.length > 1" class="segmented" role="group" :aria-label="t('Show')">
          <button type="button" :class="{ active: kind === 'all' }" :aria-pressed="kind === 'all'" @click="kind = 'all'">{{ t("All") }}</button>
          <button v-for="key in kinds" :key="key" type="button" :class="{ active: kind === key }" :aria-pressed="kind === key" @click="kind = key">
            {{ t(kindLabels[key]) }}
          </button>
        </div>
      </div>

      <ol class="next-list">
        <li v-for="entry in entries.slice(0, shown)" :key="entry.key" class="card next-item">
          <div class="poster-frame" aria-hidden="true">
            <img v-if="entry.posterUrl" :src="entry.posterUrl" alt="" loading="lazy" />
            <div v-else class="poster-placeholder" :style="{ '--hue': hue(entry.title) }"><span>{{ entry.title.trim().slice(0, 2) }}</span></div>
          </div>
          <div class="next-text">
            <RouterLink :to="entry.to" class="next-title" :lang="learningLanguage">{{ entry.title }}</RouterLink>
            <span class="muted">{{ entry.detail }}</span>
            <span v-if="entry.easiest" class="muted">
              <TextWith text="Easiest: {link} ({percent}%)" :values="{ percent: entry.easiest.percent }"><template #link><RouterLink :to="{ name: 'episode', params: { id: entry.easiest.id } }" class="next-easiest">{{ unitLabel(entry.easiest) }}</RouterLink></template></TextWith>
            </span>
          </div>
          <strong class="next-percent" :title="t('You understand {understood} of {total} words', { understood: entry.understood, total: entry.total })">{{ formatPercent(entry.percent) }}</strong>
          <div class="progress-bar compact" aria-hidden="true">
            <div class="segment learned" :style="{ width: `${share(entry) * 100}%` }" />
          </div>
        </li>
      </ol>
      <button v-if="entries.length > shown" type="button" class="next-more" @click="shown += PAGE">{{ t("Show more") }}</button>
    </template>
  </div>
</template>
