<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { api, countLabel, isBook, type JlptLevelStats, type LearningStats, type Media, type OverallProgress } from "../api/client";
import { authConfig, currentUser } from "../auth";
import ExamOffer from "../components/ExamOffer.vue";
import JlptOverview from "../components/JlptOverview.vue";
import MediaPoster from "../components/MediaPoster.vue";
import ProgressBar from "../components/ProgressBar.vue";
import StudyButton from "../components/StudyButton.vue";
import { dueCounts, learningMode, refreshDueCounts } from "../settings";
import TextWith from "../components/TextWith.vue";
import { formatNumber, formatPercent, t } from "../i18n";

const media = ref<Media[]>([]);
const overall = ref<OverallProgress | null>(null);
const loading = ref(true);
/** Ohne Wörterbuch hat kein Wort eine Bedeutung, dann ist nichts lernbar */
const dictionary = ref<"ready" | "loading" | "missing">("ready");
let dictionaryTimer: ReturnType<typeof setTimeout> | undefined;
let left = false;
const jlpt = ref<JlptLevelStats[]>([]);
const streak = ref<LearningStats["streak"] | null>(null);

const series = computed(() => media.value.filter((m) => !isBook(m) && m.units.some((u) => u.number !== null)));
const movies = computed(() => media.value.filter((m) => !isBook(m) && m.units.every((u) => u.number === null)));
const books = computed(() => media.value.filter(isBook));
const studyState = { all: "on", some: "some" } as const;
const byForm = computed(() => learningMode.value === "form");
const learnedOf = ({ learned, total, ignored }: Media["progress"]) =>
  t(byForm.value ? "{learned} / {total} forms" : "{learned} / {total} words", { learned, total: total - ignored });

async function load() {
  [media.value, overall.value, jlpt.value] = await Promise.all([
    api.listMedia(),
    api.overallProgress(),
    api.jlptStats(),
  ]);
  loading.value = false;
  await checkDictionary();
}

/** Lädt der Server gerade das Wörterbuch, wartet die Seite darauf und zeigt dann den neuen Stand. */
async function checkDictionary() {
  clearTimeout(dictionaryTimer);
  const before = dictionary.value;
  dictionary.value = (await api.features().catch(() => null))?.dictionary ?? before;
  if (left) return;
  if (dictionary.value === "loading") dictionaryTimer = setTimeout(checkDictionary, 2000);
  else if (before === "loading" && dictionary.value === "ready") await Promise.all([load(), refreshDueCounts()]);
}

onBeforeUnmount(() => {
  left = true;
  clearTimeout(dictionaryTimer);
});

// Lernmodus gewechselt: Fortschritt neu berechnen
watch(learningMode, load);

onMounted(load);
// Nur eine Zugabe: Fehlt sie, bleibt die Startseite trotzdem nutzbar
onMounted(async () => (streak.value = (await api.learningStats().catch(() => null))?.streak ?? null));
</script>

<template>
  <div class="home">
    <section>
      <div class="library-head">
        <h1>{{ t("Library") }}</h1>
        <RouterLink v-if="media.length" :to="{ name: 'next' }" class="button">{{ t("What’s next?") }}</RouterLink>
      </div>
      <p v-if="dictionary === 'loading'" class="card notice" role="status">
        {{ t("The dictionary is being set up. You can already look around, meanings appear in a moment.") }}
      </p>
      <p v-else-if="dictionary === 'missing'" class="card notice">
        {{ t("No dictionary is installed, so words have no meaning and cannot be learned.") }}
        <RouterLink v-if="currentUser?.isAdmin" :to="{ name: 'settings', params: { section: 'dictionary' } }">{{ t("Install dictionary") }}</RouterLink>
        <template v-else>{{ t("Ask an admin to install it.") }}</template>
      </p>
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
      <div v-else-if="media.length === 0" class="card empty">
        <p>{{ currentUser?.isAdmin ? t("Nothing imported yet.") : t("There is nothing here for you yet. An admin can import titles or share them with you.") }}</p>
        <RouterLink v-if="currentUser?.isAdmin" :to="{ name: 'settings', params: { section: 'import' } }" class="button primary">
          {{ t("Import series, movies or books") }}
        </RouterLink>
        <p v-else class="muted">{{ t("An admin can import series, movies and books.") }}</p>
      </div>

      <template v-else>
        <div v-if="overall" class="card overall">
          <div class="overall-percent">
            <strong>{{ formatPercent(overall.percent) }}</strong>
            <span class="muted">{{ byForm ? t("of all forms learned") : t("of all words learned") }}</span>
          </div>
          <ProgressBar :progress="overall" />
          <dl class="overall-stats">
            <div :title="t('Marked as learned by you, or not due again for at least 3 months')"><dt><span class="swatch learned" aria-hidden="true" />{{ t("Learned") }}</dt><dd>{{ overall.learned }}</dd></div>
            <div :title="t('Reviewed before, due again within 3 months')"><dt><span class="swatch learning" aria-hidden="true" />{{ t("Currently learning") }}</dt><dd>{{ overall.learning }}</dd></div>
            <div :title="t('Picked for learning, not reviewed yet')"><dt><span class="swatch planned" aria-hidden="true" />{{ t("In progress") }}</dt><dd>{{ overall.planned }}</dd></div>
            <div><dt><span class="swatch" aria-hidden="true" />{{ t("New") }}</dt><dd>{{ overall.new }}</dd></div>
          </dl>
          <p class="muted hint">
            {{ t("A learned word counts in every episode, movie and book it appears in.") }}
          </p>
        </div>

        <h2 v-if="series.length" class="section-title">{{ t("Series") }}</h2>
        <div v-if="series.length" class="poster-grid">
          <div v-for="entry in series" :key="entry.id" class="poster-item">
            <RouterLink :to="{ name: 'series', params: { id: entry.id } }" class="poster-link">
              <MediaPoster
                :src="entry.artwork.posterUrl"
                :title="entry.title"
                :subtitle="countLabel(entry.units.length, 'episode')"
                :progress="entry.progress"
                :media-id="entry.id"
              />
            </RouterLink>
            <StudyButton
              overlay
              :target="{ mediaId: entry.id }"
              :name="entry.title"
              :state="entry.studying ? studyState[entry.studying] : 'off'"
              @changed="load"
            />
          </div>
        </div>

        <h2 v-if="movies.length" class="section-title">{{ t("Movies") }}</h2>
        <div v-if="movies.length" class="poster-grid">
          <div v-for="entry in movies" :key="entry.id" class="poster-item">
            <RouterLink :to="{ name: 'episode', params: { id: entry.units[0].id } }" class="poster-link">
              <MediaPoster
                :src="entry.artwork.posterUrl"
                :title="entry.title"
                :subtitle="learnedOf(entry.progress)"
                :progress="entry.progress"
                :media-id="entry.id"
              />
            </RouterLink>
            <StudyButton
              overlay
              :target="{ mediaId: entry.id }"
              :name="entry.title"
              :state="entry.studying ? studyState[entry.studying] : 'off'"
              @changed="load"
            />
          </div>
        </div>

        <h2 v-if="books.length" class="section-title">{{ t("Books") }}</h2>
        <div v-if="books.length" class="poster-grid">
          <div v-for="entry in books" :key="entry.id" class="poster-item">
            <RouterLink :to="{ name: 'series', params: { id: entry.id } }" class="poster-link">
              <MediaPoster
                :src="entry.artwork.posterUrl"
                :title="entry.title"
                :subtitle="[entry.author, countLabel(entry.units.length, 'chapter')].filter(Boolean).join(' · ')"
                :progress="entry.progress"
                :media-id="entry.id"
              />
            </RouterLink>
            <StudyButton
              overlay
              :target="{ mediaId: entry.id }"
              :name="entry.title"
              :state="entry.studying ? studyState[entry.studying] : 'off'"
              book
              @changed="load"
            />
          </div>
        </div>
      </template>
    </section>
    <aside>
      <div v-if="dueCounts" class="card due-card">
        <h2>{{ t("Today") }}</h2>
        <div class="review-counts">
          <span class="count-new" :title="t('New')">{{ dueCounts.new }}</span>
          <span class="count-learning" :title="t('Learning')">{{ dueCounts.learning }}</span>
          <span class="count-review" :title="t('Review')">{{ dueCounts.review }}</span>
        </div>
        <RouterLink
          v-if="dueCounts.new + dueCounts.learning + dueCounts.review"
          :to="{ name: 'review' }"
          class="button primary"
        >
          {{ t("Start review") }}
        </RouterLink>
        <p v-else class="muted">{{ t("Nothing due right now.") }}</p>
        <ExamOffer v-if="dueCounts.exam" :words="dueCounts.exam" />
        <RouterLink v-if="dueCounts.brushUp" :to="{ name: 'brush-up' }" class="button">{{ t("Brush up learned words") }}</RouterLink>
        <RouterLink v-if="streak" :to="{ name: 'stats' }" class="streak-link">
          <template v-if="streak.current">
            <strong>{{ t("{n}-day streak|{n}-day streak", { n: streak.current }) }}</strong>
            <span class="muted">{{ streak.today ? t("You have reviewed today") : t("Review today to keep it") }}</span>
          </template>
          <template v-else>
            <strong>{{ t("No streak yet") }}</strong>
            <span class="muted">{{ t("Review today to start one") }}</span>
          </template>
        </RouterLink>
      </div>
      <div v-if="overall && media.length" class="card known-words">
        <h2>{{ t("Words you know") }}</h2>
        <strong>{{ formatNumber(overall.words.known) }}</strong>
        <p class="muted hint">
          <template v-if="overall.words.started">{{ t("{started} more currently learning.", { started: overall.words.started }) }}</template>
          {{ t("Different forms of a word count once.") }}
        </p>
      </div>
      <JlptOverview v-if="jlpt.length && media.length" :stats="jlpt" />
      <p v-if="currentUser?.isAdmin && authConfig.jellyfin && !authConfig.jellyfin.connected" class="card muted jf-hint">
        <TextWith text="Add a Jellyfin API key under {link} so everyone can watch the scene for every word."><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'media' } }">{{ t("Connections") }}</RouterLink></template></TextWith>
      </p>
    </aside>
  </div>
</template>
