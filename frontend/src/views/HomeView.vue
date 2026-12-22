<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { api, type ImportResult, type JlptLevelStats, type Media, type VocabularyProgress } from "../api/client";
import { authConfig, currentUser } from "../auth";
import ImportForm from "../components/ImportForm.vue";
import JellyfinImport from "../components/JellyfinImport.vue";
import JlptOverview from "../components/JlptOverview.vue";
import MediaPoster from "../components/MediaPoster.vue";
import ProgressBar from "../components/ProgressBar.vue";
import { dueCounts, learningMode } from "../settings";

const router = useRouter();
const media = ref<Media[]>([]);
const overall = ref<VocabularyProgress | null>(null);
const loading = ref(true);
const jlpt = ref<JlptLevelStats[]>([]);

const titles = computed(() => media.value.map((m) => m.title));
const series = computed(() => media.value.filter((m) => m.units.some((u) => u.number !== null)));
const movies = computed(() => media.value.filter((m) => m.units.every((u) => u.number === null)));
const vocabWord = computed(() => (learningMode.value === "form" ? "forms" : "words"));

async function load() {
  [media.value, overall.value, jlpt.value] = await Promise.all([
    api.listMedia(),
    api.overallProgress(),
    api.jlptStats(),
  ]);
  loading.value = false;
}

// Lernmodus gewechselt: Fortschritt neu berechnen
watch(learningMode, load);

function onImported(result: ImportResult) {
  router.push({ name: "episode", params: { id: result.mediaUnitId } });
}

onMounted(load);
</script>

<template>
  <div class="home">
    <section>
      <h1>Library</h1>
      <p v-if="loading" class="muted">Loading …</p>
      <div v-else-if="media.length === 0" class="card empty">
        <p>Nothing imported yet.</p>
        <p class="muted">
          {{ currentUser?.isAdmin ? "Upload a subtitle file to get started." : "An admin can import series and movies." }}
        </p>
      </div>

      <template v-else>
        <div v-if="overall" class="card overall">
          <div class="overall-percent">
            <strong>{{ overall.percent }}%</strong>
            <span class="muted">of all {{ vocabWord }} learned</span>
          </div>
          <ProgressBar :progress="overall" />
          <dl class="overall-stats">
            <div><dt>Known</dt><dd>{{ overall.known }}</dd></div>
            <div><dt>Learned in trainer</dt><dd>{{ overall.mastered }}</dd></div>
            <div><dt>In progress</dt><dd>{{ overall.learning }}</dd></div>
            <div><dt>New</dt><dd>{{ overall.new }}</dd></div>
          </dl>
          <p class="muted hint">
            Once learned, always learned: a word counts in every episode and movie it appears in.
          </p>
        </div>

        <h2 v-if="series.length" class="section-title">Series</h2>
        <div v-if="series.length" class="poster-grid">
          <RouterLink
            v-for="entry in series"
            :key="entry.id"
            :to="{ name: 'series', params: { id: entry.id } }"
            class="poster-link"
          >
            <MediaPoster
              :src="entry.artwork.posterUrl"
              :title="entry.title"
              :subtitle="`${entry.units.length} ${entry.units.length === 1 ? 'episode' : 'episodes'}`"
              :progress="entry.progress"
            />
          </RouterLink>
        </div>

        <h2 v-if="movies.length" class="section-title">Movies</h2>
        <div v-if="movies.length" class="poster-grid">
          <RouterLink
            v-for="entry in movies"
            :key="entry.id"
            :to="{ name: 'episode', params: { id: entry.units[0].id } }"
            class="poster-link"
          >
            <MediaPoster
              :src="entry.artwork.posterUrl"
              :title="entry.title"
              :subtitle="`${entry.progress.learned} / ${entry.progress.total - entry.progress.ignored} ${vocabWord}`"
              :progress="entry.progress"
            />
          </RouterLink>
        </div>
      </template>
    </section>
    <aside>
      <div v-if="dueCounts" class="card due-card">
        <h2>Today</h2>
        <div class="review-counts">
          <span class="count-new" title="New">{{ dueCounts.new }}</span>
          <span class="count-learning" title="Learning">{{ dueCounts.learning }}</span>
          <span class="count-review" title="Review">{{ dueCounts.review }}</span>
        </div>
        <RouterLink
          v-if="dueCounts.new + dueCounts.learning + dueCounts.review"
          :to="{ name: 'review' }"
          class="button primary"
        >
          Start review
        </RouterLink>
        <p v-else class="muted">Nothing due right now.</p>
      </div>
      <JlptOverview v-if="jlpt.length && media.length" :stats="jlpt" />
      <JellyfinImport
        v-if="currentUser?.isAdmin && authConfig.jellyfin && currentUser.jellyfinLinked"
        @imported="onImported"
        @changed="load"
      />
      <p v-else-if="authConfig.jellyfin && !currentUser?.jellyfinLinked" class="card muted jf-hint">
        Link your Jellyfin under <RouterLink to="/account">Account</RouterLink> to
        {{ currentUser?.isAdmin ? "import episodes directly from your library and " : "" }}watch the scene for every word.
      </p>
      <ImportForm v-if="currentUser?.isAdmin" :known-titles="titles" @imported="onImported" />
    </aside>
  </div>
</template>
