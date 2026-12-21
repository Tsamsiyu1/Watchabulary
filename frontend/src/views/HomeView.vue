<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { api, unitLabel, type ImportResult, type Media, type VocabularyProgress } from "../api/client";
import { authConfig, currentUser } from "../auth";
import ImportForm from "../components/ImportForm.vue";
import JellyfinImport from "../components/JellyfinImport.vue";
import ProgressBar from "../components/ProgressBar.vue";
import { dueCounts, learningMode } from "../settings";

const router = useRouter();
const media = ref<Media[]>([]);
const overall = ref<VocabularyProgress | null>(null);
const loading = ref(true);
/** Serien, deren Folgenliste eingeklappt ist */
const collapsed = ref(new Set<number>());

const titles = computed(() => media.value.map((m) => m.title));
const series = computed(() => media.value.filter((m) => m.units.some((u) => u.number !== null)));
const movies = computed(() => media.value.filter((m) => m.units.every((u) => u.number === null)));
const vocabWord = computed(() => (learningMode.value === "form" ? "Formen" : "Wörter"));

async function load() {
  [media.value, overall.value] = await Promise.all([api.listMedia(), api.overallProgress()]);
  loading.value = false;
}

function toggle(id: number) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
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
        <div v-for="entry in series" :key="entry.id" class="card media-card">
          <button type="button" class="media-head" @click="toggle(entry.id)">
            <span class="media-title">
              <span class="chevron">{{ collapsed.has(entry.id) ? "▸" : "▾" }}</span>
              <h3>{{ entry.title }}</h3>
              <span class="muted">{{ entry.units.length }} {{ entry.units.length === 1 ? "Folge" : "Folgen" }}</span>
            </span>
            <span class="media-stat">
              <strong>{{ entry.progress.percent }} %</strong>
              <span class="muted">{{ entry.progress.learned }} / {{ entry.progress.total - entry.progress.ignored }}</span>
            </span>
          </button>
          <ProgressBar :progress="entry.progress" />

          <ul v-if="!collapsed.has(entry.id)" class="unit-list">
            <li v-for="unit in entry.units" :key="unit.id">
              <RouterLink :to="{ name: 'episode', params: { id: unit.id } }" class="unit-row">
                <span class="unit-name">
                  {{ unitLabel(unit) }}<span v-if="unit.jellyfinItemId" class="jf-linked" title="Video in Jellyfin"> ▶</span>
                </span>
                <ProgressBar :progress="unit.progress" compact />
                <span class="unit-stat">
                  <strong>{{ unit.progress.percent }} %</strong>
                  <span class="muted">{{ unit.progress.learned }} / {{ unit.progress.total - unit.progress.ignored }} {{ vocabWord }}</span>
                </span>
              </RouterLink>
            </li>
          </ul>
        </div>

        <h2 v-if="movies.length" class="section-title">Filme</h2>
        <div v-if="movies.length" class="card media-card">
          <ul class="unit-list">
            <li v-for="entry in movies" :key="entry.id">
              <RouterLink :to="{ name: 'episode', params: { id: entry.units[0].id } }" class="unit-row">
                <span class="unit-name">
                  {{ entry.title }}<span v-if="entry.units[0].jellyfinItemId" class="jf-linked" title="Video in Jellyfin"> ▶</span>
                </span>
                <ProgressBar :progress="entry.progress" compact />
                <span class="unit-stat">
                  <strong>{{ entry.progress.percent }} %</strong>
                  <span class="muted">{{ entry.progress.learned }} / {{ entry.progress.total - entry.progress.ignored }} {{ vocabWord }}</span>
                </span>
              </RouterLink>
            </li>
          </ul>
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
