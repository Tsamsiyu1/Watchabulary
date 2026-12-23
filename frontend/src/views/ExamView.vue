<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";

import { api, positionLabel, type ExamTask, type ReviewCard, type TypedResult } from "../api/client";
import FuriganaText from "../components/FuriganaText.vue";
import ReportWord from "../components/ReportWord.vue";
import SentenceText from "../components/SentenceText.vue";
import TypedAnswer from "../components/TypedAnswer.vue";
import { showFurigana } from "../furigana";
import { formatPercent, sourceText, t } from "../i18n";
import { isPhone } from "../layout";
import { learningLanguage, learningMode, nativeLanguage, refreshDueCounts } from "../settings";

/**
 * Prüfung über fertig geübte Wörter, mit derselben Auswahl (Folge, Serie, Liste …) wie das Wiederholen. Gespeichert wird
 * jedes Wort beim Weitergehen. Wer abbricht, bekommt die übrigen beim nächsten Mal.
 */
const props = defineProps<{ episode: number | null; series: number | null; season?: number | null; jlpt?: number | "all" | null; list?: number | null; prepare?: boolean }>();
const scope = computed(() => ({ mediaUnitId: props.episode, mediaId: props.series, season: props.season, jlpt: props.jlpt, prepare: props.prepare, list: props.list }));
const route = useRoute();

interface Outcome {
  passed: boolean;
  /** Was gewählt oder getippt wurde, null bei „Weiß ich nicht“ */
  given: string | null;
  /** Gewählte Antwort */
  choice: number | null;
  typed: TypedResult | null;
}

const tasks = ref<ExamTask[]>([]);
const position = ref(0);
const outcome = ref<Outcome | null>(null);
const mistakes = ref<{ card: ReviewCard; given: string | null }[]>([]);
/** Wörter, die danach noch für eine weitere Prüfung da sind */
const remaining = ref(0);
const loading = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
const typedAnswer = ref<InstanceType<typeof TypedAnswer> | null>(null);
const nextButton = ref<HTMLButtonElement | null>(null);

const task = computed<ExamTask | undefined>(() => tasks.value[position.value]);
const example = computed(() => task.value?.card.examples[0]);
const right = computed(() => position.value - mistakes.value.length);
const finished = computed(() => tasks.value.length > 0 && !task.value);

let request = 0;
async function load() {
  const current = ++request;
  loading.value = true;
  error.value = null;
  tasks.value = [];
  position.value = 0;
  outcome.value = null;
  mistakes.value = [];
  try {
    const loaded = await api.exam(scope.value);
    if (current === request) tasks.value = loaded;
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (current === request) loading.value = false;
  }
}

async function show(result: Outcome) {
  outcome.value = result;
  await nextTick();
  // Enter geht dann weiter
  nextButton.value?.focus({ preventScroll: !isPhone.value });
}

function choose(index: number) {
  if (!task.value || outcome.value || !task.value.options[index]) return;
  void show({ passed: index === task.value.answer, given: task.value.options[index].text, choice: index, typed: null });
}

function onTyped(typed: TypedResult, given: string) {
  // Beim Lernen nach Grundformen kennt man das Wort auch mit einer anderen Form
  const passed = typed.result === "correct" || (typed.result === "form" && task.value?.card.kind === "lemma");
  void show({ passed, given, choice: null, typed });
}

const giveUp = () => show({ passed: false, given: null, choice: null, typed: null });

async function next(passed: boolean) {
  const current = task.value;
  if (!current || !outcome.value || busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await api.finishExamWord(current.card.progressId, passed);
    if (task.value !== current) return;
    if (!passed) mistakes.value.push({ card: current.card, given: outcome.value.given });
    outcome.value = null;
    position.value++;
    if (isPhone.value) window.scrollTo(0, 0);
    if (finished.value) {
      remaining.value = (await api.reviewCounts(scope.value).catch(() => null))?.exam ?? 0;
      await refreshDueCounts().catch(() => {});
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function onKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!task.value || outcome.value || document.querySelector("dialog[open]")) return;
  if (task.value.kind === "gap") {
    if (event.key.length === 1 && event.key !== " ") typedAnswer.value?.focus();
  } else if (/^[1-9]$/.test(event.key)) choose(Number(event.key) - 1);
}

/** Enter noch vom Tippen gedrückt: nicht gleich weitergehen */
const ignoreRepeat = (event: KeyboardEvent) => event.repeat && event.preventDefault();

const readingOf = (card: ReviewCard) => (card.text === card.baseForm ? card.reading : null);

onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  refreshDueCounts().catch(() => {});
});
watch(() => [props.episode, props.series, props.season, props.jlpt, props.prepare, props.list, learningMode.value], load, { immediate: true });
</script>

<template>
  <div class="review exam">
    <div class="review-head">
      <div>
        <RouterLink :to="{ name: 'review', query: route.query }" class="muted back">← {{ t("Review") }}</RouterLink>
        <h1>{{ t("Exam") }}</h1>
      </div>
      <span v-if="task" class="exam-position">{{ t("{position} of {total}", { position: position + 1, total: tasks.length }) }}</span>
    </div>
    <progress v-if="task" class="exam-progress" :value="position" :max="tasks.length" :aria-label="t('Exam')" />

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">{{ t("Loading …") }}</p>

    <article v-else-if="task" class="card flashcard" :class="{ typing: task.kind === 'gap' && !outcome }">
      <div v-if="!outcome" class="flash-front">
        <p class="muted exam-question">
          {{ task.kind === "meaning" ? t("What does this word mean?") : example ? t("Which word is missing?") : t("Which word is it?") }}
        </p>
        <FuriganaText v-if="task.kind === 'meaning'" class="flash-word" :text="task.card.text" :reading="showFurigana ? readingOf(task.card) : null" />
        <p v-else-if="example" class="flash-sentence typed-sentence"><SentenceText :example="example" gap /></p>
        <TypedAnswer v-if="task.kind === 'gap'" ref="typedAnswer" :key="task.card.progressId" :card="task.card" :audible="false" @checked="onTyped" />
        <!-- Ohne die Bedeutung würden oft mehrere Wörter in den Satz passen -->
        <p v-else-if="task.kind === 'word'" class="typed-hint" :lang="nativeLanguage">{{ task.card.meanings.slice(0, 3).join(", ") }}</p>
      </div>
      <div v-else class="flash-front">
        <p :class="['typed-result', outcome.passed ? 'typed-correct' : 'typed-wrong']" role="status">
          <template v-if="outcome.passed">{{ t("✓ Correct") }}</template>
          <template v-else>{{ outcome.typed?.result === "form" ? t("Right word, but a different form.") : t("✗ Not quite.") }}</template>
          <template v-if="outcome.given && (outcome.typed ? outcome.given !== outcome.typed.answer : !outcome.passed)">{{ " " + t("Your answer: {given}", { given: outcome.given }) }}</template>
        </p>
        <FuriganaText v-if="outcome.typed" class="flash-word" :text="outcome.typed.answer" :reading="outcome.typed.reading" />
        <FuriganaText v-else class="flash-word" :text="task.card.text" :reading="readingOf(task.card)" />
        <p v-if="(outcome.typed?.answer ?? task.card.text) !== task.card.baseForm" class="flash-base">
          <span class="muted">{{ t("Base form") }}</span>
          <FuriganaText class="flash-base-word" :text="task.card.baseForm" :reading="task.card.reading" />
        </p>
        <p class="exam-meaning" :lang="nativeLanguage">{{ task.card.meanings.slice(0, 3).join(", ") }}</p>
        <template v-if="example">
          <p class="flash-sentence"><SentenceText :example="example" /></p>
          <p class="muted source">{{ sourceText(example.source) }} · {{ positionLabel(example.unitType, example.startTime) }}</p>
        </template>
        <ReportWord :key="task.card.progressId" :progress-id="task.card.progressId" :word="task.card.text" :example="example" />
      </div>

      <ol v-if="task.options.length && !outcome" class="exam-options">
        <li v-for="(option, index) in task.options" :key="option.text">
          <button type="button" @click="choose(index)">
            <kbd>{{ index + 1 }}</kbd>
            <FuriganaText v-if="task.kind === 'word'" :text="option.text" :reading="showFurigana ? option.reading : null" />
            <span v-else :lang="nativeLanguage">{{ option.text }}</span>
          </button>
        </li>
      </ol>

      <div class="exam-actions">
        <button v-if="!outcome" type="button" @click="giveUp">{{ t("I don't know") }}</button>
        <template v-else>
          <!-- Vertippt oder ein anderes passendes Wort -->
          <button v-if="outcome.typed && !outcome.passed" type="button" :disabled="busy" @click="next(true)">{{ t("Count as correct") }}</button>
          <button ref="nextButton" type="button" class="primary" :disabled="busy" @keydown.enter="ignoreRepeat" @click="next(outcome.passed)">
            {{ position + 1 < tasks.length ? t("Next") : t("Show result") }} <kbd>{{ t("Enter") }}</kbd>
          </button>
        </template>
      </div>
    </article>

    <div v-else-if="finished" class="card review-done">
      <h2>{{ mistakes.length ? t("Exam finished") : t("Everything correct!") }}</h2>
      <p class="exam-score">{{ t("{right} of {total} correct", { right, total: tasks.length }) }} · {{ formatPercent(Math.round((right / tasks.length) * 100)) }}</p>
      <template v-if="mistakes.length">
        <p class="muted">{{ t("These words come back in the review in about 10 minutes and then in another exam.") }}</p>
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
        <button v-if="remaining" type="button" @click="load">{{ t("Next exam ({n} word)|Next exam ({n} words)", { n: remaining }) }}</button>
        <RouterLink :to="{ name: 'review', query: route.query }" class="button">{{ t("Back to review") }}</RouterLink>
      </div>
    </div>

    <div v-else-if="!error" class="card review-done">
      <h2>{{ t("No exam yet") }}</h2>
      <p class="muted">{{ t("An exam appears once you have finished practising at least 5 words, in other words when they are past the learning steps.") }}</p>
      <div class="review-extra"><RouterLink :to="{ name: 'review', query: route.query }" class="button">{{ t("Back to review") }}</RouterLink></div>
    </div>
  </div>
</template>
