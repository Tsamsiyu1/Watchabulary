<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";

import { api, type ExamTask, type ReviewCard } from "../api/client";
import FuriganaText from "../components/FuriganaText.vue";
import SentenceText from "../components/SentenceText.vue";
import TaskCard from "../components/TaskCard.vue";
import { formatPercent, t } from "../i18n";
import { isPhone } from "../layout";
import { preloadScene } from "../playback";
import { readingOf } from "../reading";
import { upcomingScene } from "../round";
import { learningMode, nativeLanguage, refreshDueCounts } from "../settings";
import { canPlay } from "../videos";

/**
 * Prüfung über fertig geübte Wörter, mit derselben Auswahl (Folge, Serie, Liste …) wie das Wiederholen. Gespeichert wird
 * jedes Wort beim Weitergehen. Wer abbricht, bekommt die übrigen beim nächsten Mal.
 *
 * Mit brushUp das Auffrischen: dieselben Aufgaben jederzeit, ohne dass richtige Antworten den Lernplan ändern.
 */
const props = defineProps<{ episode: number | null; series: number | null; season?: number | null; jlpt?: number | "all" | null; list?: number | null; prepare?: boolean; brushUp?: boolean }>();
const scope = computed(() => ({ mediaUnitId: props.episode, mediaId: props.series, season: props.season, jlpt: props.jlpt, prepare: props.prepare, list: props.list }));
const route = useRoute();

const tasks = ref<ExamTask[]>([]);
const position = ref(0);
const mistakes = ref<{ card: ReviewCard; given: string | null }[]>([]);
/** Wörter für eine weitere Prüfung oder zum weiteren Auffrischen */
const remaining = ref(0);
const loading = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);

const title = computed(() => (props.brushUp ? t("Brush up") : t("Exam")));
const task = computed<ExamTask | undefined>(() => tasks.value[position.value]);
const nextScene = computed(() => upcomingScene(tasks.value.slice(position.value + 1)));
const right = computed(() => position.value - mistakes.value.length);
const finished = computed(() => tasks.value.length > 0 && !task.value);

let request = 0;
async function load() {
  const current = ++request;
  loading.value = true;
  error.value = null;
  tasks.value = [];
  position.value = 0;
  mistakes.value = [];
  try {
    const loaded = await (props.brushUp ? api.brushUp : api.exam)(scope.value, canPlay.value);
    if (current === request) tasks.value = loaded;
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (current === request) loading.value = false;
  }
}

async function next(passed: boolean, given: string | null) {
  const current = task.value;
  if (!current || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await (props.brushUp ? api.finishBrushUpWord : api.finishExamWord)(current.card.progressId, passed);
    if (task.value !== current) return;
    if (!passed) mistakes.value.push({ card: current.card, given });
    position.value++;
    if (isPhone.value) window.scrollTo(0, 0);
    if (finished.value) {
      const counts = await api.reviewCounts(scope.value).catch(() => null);
      remaining.value = (props.brushUp ? counts?.brushUp : counts?.exam) ?? 0;
      await refreshDueCounts().catch(() => {});
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

onBeforeUnmount(() => {
  preloadScene(null);
  refreshDueCounts().catch(() => {});
});
watch(() => [props.brushUp, props.episode, props.series, props.season, props.jlpt, props.prepare, props.list, learningMode.value], load, { immediate: true });
</script>

<template>
  <div class="review exam">
    <div class="review-head">
      <div>
        <RouterLink :to="{ name: 'review', query: route.query }" class="muted back">← {{ t("Review") }}</RouterLink>
        <h1>{{ title }}</h1>
        <p v-if="brushUp" class="muted">{{ t("Right answers leave your schedule as it is.") }}</p>
      </div>
      <span v-if="task" class="exam-position">{{ t("{position} of {total}", { position: position + 1, total: tasks.length }) }}</span>
    </div>
    <progress v-if="task" class="exam-progress" :value="position" :max="tasks.length" :aria-label="title" />

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">{{ t("Loading …") }}</p>

    <TaskCard v-else-if="task" :key="position" :task="task" :next-scene="nextScene" :busy="busy" :next-label="position + 1 < tasks.length ? undefined : t('Show result')" @done="next" />

    <div v-else-if="finished" class="card review-done">
      <h2>{{ mistakes.length ? (brushUp ? t("Done for now!") : t("Exam finished")) : t("Everything correct!") }}</h2>
      <p class="exam-score">{{ t("{right} of {total} correct", { right, total: tasks.length }) }} · {{ formatPercent(Math.round((right / tasks.length) * 100)) }}</p>
      <template v-if="mistakes.length">
        <p class="muted">{{ brushUp ? t("These words come back in the review in about 10 minutes.") : t("These words come back in the review in about 10 minutes and then in another exam.") }}</p>
        <ul class="exam-mistakes">
          <li v-for="{ card, given } in mistakes" :key="card.progressId">
            <FuriganaText class="exam-mistake-word" :text="card.text" :reading="readingOf(card)" />
            <span :lang="nativeLanguage">{{ card.meanings.slice(0, 3).join(", ") }}</span>
            <span v-if="given" class="muted">{{ t("Your answer: {given}", { given }) }}</span>
            <span v-if="card.examples[0]" class="exam-mistake-sentence"><SentenceText :example="card.examples[0]" /></span>
          </li>
        </ul>
      </template>
      <div class="review-extra">
        <button v-if="remaining" type="button" @click="load">{{ brushUp ? t("Keep brushing up") : t("Next exam ({n} word)|Next exam ({n} words)", { n: remaining }) }}</button>
        <RouterLink :to="{ name: 'review', query: route.query }" class="button">{{ t("Back to review") }}</RouterLink>
      </div>
    </div>

    <div v-else-if="!error" class="card review-done">
      <h2>{{ brushUp ? t("Nothing to brush up right now") : t("No exam yet") }}</h2>
      <p v-if="brushUp" class="muted">{{ t("Here you can repeat words that are past the learning steps. Words that are due come up in the review first.") }}</p>
      <p v-else class="muted">{{ t("An exam appears once you have finished practising at least 5 words, in other words when they are past the learning steps.") }}</p>
      <div class="review-extra"><RouterLink :to="{ name: 'review', query: route.query }" class="button">{{ t("Back to review") }}</RouterLink></div>
    </div>
  </div>
</template>
