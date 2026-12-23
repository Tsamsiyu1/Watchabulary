<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, countLabel, isBook, seasonLabel, unitLabel, type MediaDetails, type MediaUnit, type VocabularyProgress } from "../api/client";
import MediaPoster from "../components/MediaPoster.vue";
import ProgressBar from "../components/ProgressBar.vue";
import StudyBar from "../components/StudyBar.vue";
import StudyButton from "../components/StudyButton.vue";
import { currentUser } from "../auth";
import { useMediaPositions } from "../positions";
import { learningLanguage, learningMode } from "../settings";

const props = defineProps<{ id: number }>();

const media = ref<MediaDetails | null>(null);
const positions = useMediaPositions(
  () => media.value?.id,
  () => media.value?.progress,
);
const error = ref<string | null>(null);
const tmdbAvailable = ref(false);
const tmdbId = ref("");
const artworkBusy = ref(false);
const artworkMessage = ref<string | null>(null);
/** gewählte Staffel (null = ohne Staffelnummer) */
const activeSeason = ref<number | null | undefined>(undefined);

interface Season {
  key: number | null;
  label: string;
  posterUrl: string | null;
  units: MediaUnit[];
  progress: VocabularyProgress | undefined;
  /** Wodurch die ganze Staffel gelernt wird */
  studying: "series" | "season" | null;
  /** ganz, zum Teil (einzelne Folgen) oder gar nicht */
  state: "on" | "some" | "off";
}

const seasons = computed<Season[]>(() => {
  if (!media.value) return [];
  const groups = new Map<number | null, MediaUnit[]>();
  for (const unit of media.value.units) {
    const list = groups.get(unit.season) ?? [];
    list.push(unit);
    groups.set(unit.season, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a ?? 9999) - (b ?? 9999))
    .map(([key, units]) => {
      const studying = media.value!.seasons.find((s) => s.season === key)?.studying ?? null;
      return {
        key,
        studying,
        state: studying ? ("on" as const) : units.some((u) => u.studying) ? ("some" as const) : ("off" as const),
        label: seasonLabel(key),
        progress: media.value!.seasons.find((s) => s.season === key)?.progress,
        posterUrl: units.find((u) => u.artwork.seasonPosterUrl)?.artwork.seasonPosterUrl ?? media.value!.artwork.posterUrl,
        units: [...units].sort((a, b) => (a.number ?? 0) - (b.number ?? 0)),
      };
    });
});

const currentSeason = computed(
  () => seasons.value.find((s) => s.key === activeSeason.value) ?? seasons.value[0] ?? null,
);
/** Ein Buch hat statt Staffeln und Folgen nur Kapitel */
const book = computed(() => media.value !== null && isBook(media.value));
const vocabWord = computed(() => (learningMode.value === "form" ? "forms" : "words"));
const mediaState = computed(() => ({ all: "on", some: "some", none: "off" })[media.value?.studying ?? "none"] as "on" | "some" | "off");
const heroStyle = computed(() =>
  media.value?.artwork.backdropUrl ? { backgroundImage: `url("${media.value.artwork.backdropUrl}")` } : {},
);

function episodeName(unit: MediaUnit): string {
  if (unit.number === null) return unitLabel(unit);
  return unit.title ? `${unit.number}. ${unit.title}` : `Episode ${unit.number}`;
}

async function load() {
  error.value = null;
  try {
    const [entry, features] = await Promise.all([api.getMedia(props.id), api.features()]);
    media.value = entry;
    tmdbAvailable.value = features.tmdb;
    if (activeSeason.value === undefined || !seasons.value.some((s) => s.key === activeSeason.value)) {
      activeSeason.value = seasons.value[0]?.key;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function loadArtwork() {
  if (!media.value) return;
  artworkBusy.value = true;
  artworkMessage.value = null;
  try {
    const id = Number(tmdbId.value);
    await api.refreshArtwork(media.value.id, Number.isInteger(id) && id > 0 ? { tmdbId: id, type: "tv" } : undefined);
    await load();
    artworkMessage.value = "Images updated.";
  } catch (e) {
    artworkMessage.value = e instanceof Error ? e.message : String(e);
  } finally {
    artworkBusy.value = false;
  }
}

watch(() => [props.id, learningMode.value], load, { immediate: true });
</script>

<template>
  <p v-if="error" class="error">{{ error }}</p>
  <div v-else-if="media" class="series-page">
    <header class="series-hero" :style="heroStyle">
      <MediaPoster :src="media.artwork.posterUrl" :title="media.title" />
      <div>
        <RouterLink to="/" class="back">← Library</RouterLink>
        <h1>{{ media.title }}</h1>
        <p v-if="book" class="muted">
          <span v-if="media.author" :lang="learningLanguage">{{ media.author }} · </span>{{ countLabel(media.units.length, "chapter") }}
        </p>
        <p v-else class="muted">
          {{ seasons.length }} {{ seasons.length === 1 ? "season" : "seasons" }} · {{ media.units.length }}
          {{ media.units.length === 1 ? "episode" : "episodes" }}
        </p>
        <div class="series-stats">
          <strong>{{ media.progress.percent }}%</strong>
          <span class="muted">
            {{ media.progress.learned }} of {{ media.progress.total - media.progress.ignored }} {{ vocabWord }} learned
          </span>
        </div>
        <ProgressBar :progress="media.progress" :positions="positions?.media" />
        <div v-if="tmdbAvailable && currentUser?.isAdmin && !book" class="series-actions">
          <button type="button" :disabled="artworkBusy" @click="loadArtwork">
            {{ artworkBusy ? "Loading …" : "Load images from TMDB" }}
          </button>
          <input v-model="tmdbId" type="text" inputmode="numeric" placeholder="TMDB ID (optional)" />
          <span v-if="artworkMessage" class="muted">{{ artworkMessage }}</span>
        </div>
      </div>
    </header>

    <StudyBar
      :label="book ? 'Whole book' : seasons.length > 1 ? 'Whole series' : 'Vocabulary trainer'"
      :name="media.title"
      :kind="book ? 'book' : 'series'"
      :media-id="media.id"
      :progress="media.progress"
      :state="mediaState"
      @changed="load"
    />

    <section v-if="book">
      <h2 class="section-title">Chapters</h2>
      <ol class="card chapter-list">
        <li v-for="unit in currentSeason?.units" :key="unit.id">
          <RouterLink :to="{ name: 'episode', params: { id: unit.id } }">
            <strong :lang="learningLanguage">{{ unitLabel(unit) }}</strong>
            <span class="muted">
              {{ countLabel(unit.subtitleCount, "sentence") }}<template v-if="unit.progress"> · {{ unit.progress.learned }} / {{ unit.progress.total - unit.progress.ignored }} {{ vocabWord }} learned</template>
            </span>
            <ProgressBar v-if="unit.progress" :progress="unit.progress" :positions="positions?.units[unit.id]" compact />
          </RouterLink>
          <StudyButton
            book
            :target="{ mediaUnitId: unit.id }"
            :name="`${media.title}, ${unitLabel(unit)}`"
            :state="unit.studying ? 'on' : 'off'"
            :included-by="unit.studying === 'episode' ? null : unit.studying"
            @changed="load"
          />
        </li>
      </ol>
    </section>

    <section v-if="!book && seasons.length > 1">
      <h2 class="section-title">Seasons</h2>
      <div class="poster-grid season-grid">
        <div v-for="season in seasons" :key="String(season.key)" class="poster-item">
          <button
            type="button"
            :class="['poster-link', { active: currentSeason?.key === season.key }]"
            @click="activeSeason = season.key"
          >
            <MediaPoster
              :src="season.posterUrl"
              :title="season.label"
              :subtitle="`${season.units.length} ${season.units.length === 1 ? 'episode' : 'episodes'}`"
            />
          </button>
          <StudyButton
            overlay
            :target="{ mediaId: media.id, season: season.key }"
            :name="`${media.title}, ${season.label}`"
            :state="season.state"
            :included-by="season.studying === 'series' ? 'series' : null"
            @changed="load"
          />
        </div>
      </div>
    </section>

    <section v-if="!book && currentSeason">
      <h2 class="section-title">{{ currentSeason.label }}</h2>
      <StudyBar
        v-if="seasons.length > 1 && currentSeason.progress"
        :label="currentSeason.label"
        :name="`${media.title}, ${currentSeason.label}`"
        kind="season"
        :media-id="media.id"
        :season="currentSeason.key"
        :progress="currentSeason.progress"
        :state="currentSeason.state"
        :included-by="currentSeason.studying === 'series' ? 'series' : null"
        @changed="load"
      />
      <div class="poster-grid thumbs">
        <div v-for="unit in currentSeason.units" :key="unit.id" class="poster-item">
          <RouterLink :to="{ name: 'episode', params: { id: unit.id } }" class="poster-link">
            <MediaPoster
              shape="thumb"
              :src="unit.artwork.thumbUrl"
              :title="episodeName(unit)"
              :subtitle="
                unit.progress
                  ? `${unit.progress.learned} / ${unit.progress.total - unit.progress.ignored} ${vocabWord} learned${unit.jellyfinItemId ? ' · ▶ Jellyfin' : ''}`
                  : undefined
              "
              :progress="unit.progress"
              :positions="positions?.units[unit.id]"
            />
          </RouterLink>
          <StudyButton
            overlay
            :target="{ mediaUnitId: unit.id }"
            :name="`${media.title}, ${episodeName(unit)}`"
            :state="unit.studying ? 'on' : 'off'"
            :included-by="unit.studying === 'episode' ? null : unit.studying"
            @changed="load"
          />
        </div>
      </div>
    </section>
  </div>
  <p v-else class="muted">Loading …</p>
</template>
