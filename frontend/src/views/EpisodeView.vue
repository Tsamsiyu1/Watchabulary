<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, countLabel, isChapter, unitLabel, type PreparationWord, type ReviewCounts, type VocabularyItem } from "../api/client";
import EpisodePreparation from "../components/EpisodePreparation.vue";
import ProgressBar from "../components/ProgressBar.vue";
import { reviewLabels } from "../stages";
import StudyButton from "../components/StudyButton.vue";
import VocabularyList from "../components/VocabularyList.vue";
import { useUnitPositions } from "../positions";
import { videosAllowed } from "../videos";
import { learningMode, refreshDueCounts } from "../settings";
import { formatPercent, t } from "../i18n";

const props = defineProps<{ id: number }>();

const unit = ref<Awaited<ReturnType<typeof api.getMediaUnit>> | null>(null);
const positions = useUnitPositions(
  () => unit.value?.id ?? props.id,
  () => unit.value?.progress,
);
const items = ref<VocabularyItem[]>([]);
const loading = ref(true);

const reviewCounts = ref<ReviewCounts | null>(null);
const reviewDue = computed(() =>
  reviewCounts.value ? reviewCounts.value.new + reviewCounts.value.learning + reviewCounts.value.review : 0,
);
/** Ein Film ist ein Werk mit genau einer Folge */
const isMovie = computed(() => unit.value?.number === null);
const chapter = computed(() => unit.value !== null && isChapter(unit.value.type));
const kind = computed(() => (chapter.value ? "chapter" : isMovie.value ? "movie" : "episode"));

async function loadReviewCounts() {
  reviewCounts.value = await api.reviewCounts({ mediaUnitId: props.id });
}

async function load() {
  loading.value = true;
  const [unitData, vocabulary] = await Promise.all([
    api.getMediaUnit(props.id),
    api.getVocabulary(props.id, learningMode.value),
    loadReviewCounts(),
  ]);
  unit.value = unitData;
  items.value = vocabulary.items;
  loading.value = false;
}

async function refresh() {
  const [unitData] = await Promise.all([api.getMediaUnit(props.id), loadReviewCounts(), refreshDueCounts()]);
  unit.value = unitData;
}

/** In der Vorbereitung als bekannt markiert: auch in der Wortliste darunter */
async function onKnown(word: PreparationWord) {
  const item = items.value.find((entry) => entry.kind === word.kind && entry.id === word.id);
  if (item) Object.assign(item, { status: "known", stage: "learned" });
  await refresh();
}

watch(() => [props.id, learningMode.value], load, { immediate: true });
</script>

<template>
  <div v-if="unit" class="episode">
    <div class="episode-head">
      <div>
        <RouterLink
          :to="unit.number !== null ? { name: 'series', params: { id: unit.mediaId } } : { name: 'library' }"
          class="muted back"
        >
          ← {{ unit.number !== null ? unit.mediaTitle : t("Library") }}
        </RouterLink>
        <h1>{{ unit.mediaTitle }}</h1>
        <p class="muted">{{ unitLabel(unit) }} · {{ countLabel(unit.subtitleCount, chapter ? "sentence" : "subtitle line") }}</p>
        <RouterLink v-if="unit.watchable && videosAllowed" :to="{ name: 'watch', params: { id: unit.id } }" class="button watch-button">
          ▶ {{ isMovie ? t("Watch movie") : t("Watch episode") }}
        </RouterLink>
      </div>
      <div class="stat">
        <template v-if="unit.progress">
          <strong>{{ formatPercent(unit.progress.percent) }}</strong>
          <span class="muted">{{ t("{learned} of {total} learned", { learned: unit.progress.learned, total: unit.progress.total - unit.progress.ignored }) }}</span>
          <ProgressBar :progress="unit.progress" :positions="positions" />
        </template>
      </div>
    </div>

    <div class="deck-bar card">
      <div>
        <strong>{{ t("Vocabulary trainer") }}</strong>
        <span v-if="reviewCounts" class="muted">
          {{ t("{new} new · {due} due", { new: reviewCounts.new, due: reviewCounts.learning + reviewCounts.review }) }}
        </span>
      </div>
      <div class="deck-actions">
        <StudyButton
          :target="isMovie ? { mediaId: unit.mediaId } : { mediaUnitId: unit.id }"
          :name="`${unit.mediaTitle}, ${unitLabel(unit)}`"
          :state="unit.studying ? 'on' : 'off'"
          :included-by="isMovie || unit.studying === 'episode' ? null : unit.studying"
          :book="chapter"
          @changed="load"
        />
        <RouterLink v-if="reviewCounts?.brushUp" :to="{ name: 'brush-up', query: { episode: id } }" class="button">{{ t("Brush up") }}</RouterLink>
        <RouterLink :to="{ name: 'review', query: { episode: id } }" class="button primary" :class="{ disabled: !reviewDue }">
          {{ t(reviewLabels[kind]) }}
        </RouterLink>
      </div>
    </div>

    <EpisodePreparation :unit="unit" :kind="kind" @known="onKnown" />

    <VocabularyList :items="items" :loading="loading" :unit="unit" @changed="refresh" />
  </div>
</template>
