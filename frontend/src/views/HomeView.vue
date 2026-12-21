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
const vocabWord = computed(() => (learningMode.value === "form" ? "Formen" : "Wörter"));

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
      <h1>Bibliothek</h1>
      <p v-if="loading" class="muted">Lädt …</p>
      <div v-else-if="media.length === 0" class="card empty">
        <p>Noch nichts importiert.</p>
        <p class="muted">Lade rechts eine Untertiteldatei hoch, um loszulegen.</p>
      </div>

      <template v-else>
        <div v-if="overall" class="card overall">
          <div class="overall-percent">
            <strong>{{ overall.percent }} %</strong>
            <span class="muted">aller {{ vocabWord }} gelernt</span>
          </div>
          <ProgressBar :progress="overall" />
          <dl class="overall-stats">
            <div><dt>Kenne ich</dt><dd>{{ overall.known }}</dd></div>
            <div><dt>Im Trainer gelernt</dt><dd>{{ overall.mastered }}</dd></div>
            <div><dt>In Arbeit</dt><dd>{{ overall.learning }}</dd></div>
            <div><dt>Neu</dt><dd>{{ overall.new }}</dd></div>
          </dl>
          <p class="muted hint">
            Gelernt ist gelernt: Ein Wort zählt in jeder Folge und jedem Film, in dem es vorkommt.
          </p>
        </div>

        <h2 v-if="series.length" class="section-title">Serien</h2>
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
              :subtitle="`${entry.units.length} ${entry.units.length === 1 ? 'Folge' : 'Folgen'}`"
              :progress="entry.progress"
            />
          </RouterLink>
        </div>

        <h2 v-if="movies.length" class="section-title">Filme</h2>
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
        <h2>Heute lernen</h2>
        <div class="review-counts">
          <span class="count-new" title="Neu">{{ dueCounts.new }}</span>
          <span class="count-learning" title="Lernen">{{ dueCounts.learning }}</span>
          <span class="count-review" title="Wiederholen">{{ dueCounts.review }}</span>
        </div>
        <RouterLink
          v-if="dueCounts.new + dueCounts.learning + dueCounts.review"
          :to="{ name: 'review' }"
          class="button primary"
        >
          Lernen starten
        </RouterLink>
        <p v-else class="muted">Gerade nichts fällig.</p>
      </div>
      <JlptOverview v-if="jlpt.length && media.length" :stats="jlpt" />
      <JellyfinImport
        v-if="authConfig.jellyfin && currentUser?.jellyfinLinked"
        @imported="onImported"
        @changed="load"
      />
      <p v-else-if="authConfig.jellyfin" class="card muted jf-hint">
        Verknüpfe unter <RouterLink to="/konto">Konto</RouterLink> dein Jellyfin, um Folgen direkt aus deiner Bibliothek
        zu importieren und zu jeder Vokabel die Szene anzusehen.
      </p>
      <ImportForm :known-titles="titles" @imported="onImported" />
    </aside>
  </div>
</template>
