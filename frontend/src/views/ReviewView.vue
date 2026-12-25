<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import { api, isBook, isChapter, positionLabel, seasonLabel, unitLabel, type LineTranslation, type Rating, type ReviewCard, type ReviewCounts, type ReviewExample, type SceneRequest, type TypedResult } from "../api/client";
import CardOptions from "../components/CardOptions.vue";
import JlptBadge from "../components/JlptBadge.vue";
import ExamOffer from "../components/ExamOffer.vue";
import FuriganaText from "../components/FuriganaText.vue";
import KanjiLinks from "../components/KanjiLinks.vue";
import ReportWord from "../components/ReportWord.vue";
import SceneClip from "../components/SceneClip.vue";
import MeaningList from "../components/MeaningList.vue";
import SentenceGrammar from "../components/SentenceGrammar.vue";
import SentenceLookup from "../components/SentenceLookup.vue";
import SentenceMeanings from "../components/SentenceMeanings.vue";
import SentenceText from "../components/SentenceText.vue";
import TaskCard from "../components/TaskCard.vue";
import TypedAnswer from "../components/TypedAnswer.vue";
import TranslatedSentence from "../components/TranslatedSentence.vue";
import { showFurigana } from "../furigana";
import { levelName, levelTest } from "../languages";
import { isPhone } from "../layout";
import { playback, preloadScene } from "../playback";
import { planRound, repeatStep, roundRating, taskOf, upcomingScene, type RoundStep } from "../round";
import { currentScene, playScene, sceneOf } from "../scene";
import { largePlayer, learningLanguage, learningMode, nativeLanguage, newWordRounds, refreshDueCounts } from "../settings";
import { canPlay } from "../videos";
import TextWith from "../components/TextWith.vue";
import { formatDate, formatNumber, grammarText, sourceText, t, type MessageKey } from "../i18n";

const props = defineProps<{
  episode: number | null;
  series: number | null;
  /** Staffel der Serie, null = Folgen ohne Staffel, undefined = alle */
  season?: number | null;
  /** Nur Wörter dieser Stufe (JLPT oder CEFR), aus allen Serien */
  jlpt?: number | "all" | null;
  /** Nur Wörter dieser Vokabelliste */
  list?: number | null;
  /** Vorbereitung auf die Folge: nur die Wörter, die dort am meisten bringen */
  prepare?: boolean;
}>();

const scope = computed(() => ({ mediaUnitId: props.episode, mediaId: props.series, season: props.season, jlpt: props.jlpt, prepare: props.prepare, list: props.list }));
const jlptName = computed(() => (typeof props.jlpt === "number" ? levelName(learningLanguage.value, props.jlpt) : levelTest(learningLanguage.value)));

const card = ref<ReviewCard | null>(null);
const counts = ref<ReviewCounts | null>(null);
const revealed = ref(false);
/** Hörmodus: Die Szene ließ sich nicht laden, dann erscheint der Text wie sonst */
const sceneFailed = ref(false);
/** Hörmodus: Satz mit Lücke als Hilfe eingeblendet */
const gapShown = ref(false);
/** Lückentext: Ergebnis und was getippt wurde */
const typed = ref<(TypedResult & { text: string }) | null>(null);
const typedAnswer = ref<InstanceType<typeof TypedAnswer> | null>(null);
/** Lückentext: aufgedeckt, ohne etwas zu tippen */
const gaveUp = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
/** Name der Folge, Staffel oder Serie, auf die sich das Lernen beschränkt */
const scopeTitle = ref<string | null>(null);
/** Es geht um ein Buch oder eines seiner Kapitel */
const scopeIsBook = ref(false);
const reviewedThisSession = ref(0);

const buttons: { rating: Rating; label: MessageKey; key: string }[] = [
  { rating: "again", label: "Again", key: "1" },
  { rating: "hard", label: "Hard", key: "2" },
  { rating: "good", label: "Good", key: "3" },
  { rating: "easy", label: "Easy", key: "4" },
];

const stateLabels: Record<ReviewCard["state"], MessageKey> = {
  new: "New",
  learning: "Learning##state",
  review: "Review##state",
  relearning: "Relearning",
};

/** Runde mit neuen Wörtern: die übrigen Schritte, der erste ist gerade dran. Leer außerhalb einer Runde. */
const steps = shallowRef<RoundStep[]>([]);
/** Zählt jeden gezeigten Schritt, damit auch dieselbe Aufgabe beim zweiten Versuch leer ist */
const shown = ref(0);
/** Wörter der Runde, bei denen etwas falsch war */
const roundMistakes = new Set<number>();
/** Aufgabe der Runde, null beim Kennenlernen und außerhalb */
const task = computed(() => (steps.value.length ? taskOf(steps.value[0]) : null));
const introducing = computed(() => steps.value.length > 0 && !task.value);

/** Gesetzt, wenn gleich wiederkommende Lernkarten vorgezogen werden: jede, die bis dahin dran war, einmal */
const ahead = ref<string | null>(null);

function reviewSoon() {
  ahead.value = counts.value?.now ?? null;
  loadNext();
}

/** In einer Runde ist die Karte gleich aufgedeckt */
function showCard(value: ReviewCard | null) {
  card.value = value;
  shown.value++;
  revealed.value = steps.value.length > 0;
  if (isPhone.value) window.scrollTo(0, 0);
  sceneFailed.value = false;
  gapShown.value = false;
  typed.value = null;
  gaveUp.value = false;
}

/** Nächster Schritt der Runde. Ist es der letzte zu einem Wort, wird es bewertet und gehört dann zum Lernplan. */
async function nextStep(passed: boolean, known = false) {
  const [step, ...following] = steps.value;
  if (!step || busy.value) return;
  const { word } = step;
  const { progressId } = word.card;
  if (!passed) roundMistakes.add(progressId);
  const rest = known ? following.filter((other) => other.word !== word) : passed ? following : repeatStep(step, following);
  busy.value = true;
  error.value = null;
  try {
    if (!rest.some((other) => other.word === word)) {
      await api.answerReview(progressId, known ? "easy" : roundRating(roundMistakes.has(progressId)));
      reviewedThisSession.value++;
      // Inzwischen eine andere Auswahl geöffnet
      if (steps.value[0] !== step) return;
      if (!rest.length) return await loadNext();
      counts.value = await api.reviewCounts(scope.value).catch(() => counts.value);
      if (steps.value[0] !== step) return;
    }
    steps.value = rest;
    showCard(rest[0].word.card);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function loadNext() {
  error.value = null;
  try {
    const next = await api.nextReview(scope.value, ahead.value);
    const words = newWordRounds.value && next.card?.state === "new" ? await api.newWords(scope.value, canPlay.value) : [];
    counts.value = next.counts;
    roundMistakes.clear();
    steps.value = planRound(words);
    showCard(steps.value[0]?.word.card ?? next.card);
    // Nichts mehr dran: auch die Zahl in der Kopfzeile
    if (!next.card) await refreshDueCounts();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

/** Vorlernen: Auswahl, wie viele neue Wörter heute noch dazukommen */
const extraChoices = computed(() => {
  const later = counts.value?.newLater ?? 0;
  return later > 0 ? [...new Set([5, 10, 20].map((count) => Math.min(count, later)))] : [];
});

async function learnExtra(count: number) {
  if (busy.value) return;
  busy.value = true;
  try {
    await api.learnExtra(count);
    await loadNext();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

// Ist gerade nichts dran, die nächste Karte zeigen, sobald sie fällig ist
let dueTimer: ReturnType<typeof setTimeout> | undefined;
watch([card, counts], () => {
  clearTimeout(dueTimer);
  if (card.value || !counts.value?.nextDueAt) return;
  const wait = new Date(counts.value.nextDueAt).getTime() - new Date(counts.value.now).getTime();
  if (wait < 60 * 60_000) dueTimer = setTimeout(loadNext, Math.max(wait, 0) + 1500);
});

async function rate(rating: Rating) {
  if (!card.value || !revealed.value || busy.value) return;
  busy.value = true;
  try {
    await api.answerReview(card.value.progressId, rating);
    reviewedThisSession.value++;
    await loadNext();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

/** Abstand bis zur nächsten Fälligkeit, kurz wie in Anki: "1 min", "10 min", "4 d", "2 mo". */
function formatInterval(iso: string): string {
  const minutes = Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
  if (minutes < 60) return t("{n} min", { n: minutes });
  const hours = minutes / 60;
  if (hours < 24) return t("{n} h", { n: Math.round(hours) });
  const days = hours / 24;
  if (days < 30) return t("{n} d", { n: Math.round(days) });
  if (days < 365) return t("{n} mo", { n: Math.round(days / 30) });
  return t("{years} y", { years: formatNumber(days / 365, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
}

const nextDue = computed(() => {
  const at = counts.value?.nextDueAt;
  if (!at) return null;
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? t("today at {time}", { time: formatDate(date, { hour: "2-digit", minute: "2-digit" }) })
    : t("on {date}", { date: formatDate(date, { weekday: "long", day: "numeric", month: "long" }) });
});

/** DeepL ist eingerichtet */
const canTranslate = ref(false);
const translation = ref<LineTranslation | null>(null);
const translationError = ref<string | null>(null);

/** Schon beim Aufschlagen der Karte laden, damit die Übersetzung mit der Antwort da ist. */
async function loadTranslation() {
  translation.value = null;
  translationError.value = null;
  const current = card.value;
  const example = current?.examples[0];
  if (!example || !canTranslate.value || task.value) return;
  try {
    const result = await api.translateLine(example);
    if (card.value === current) translation.value = result;
  } catch (e) {
    if (card.value === current) translationError.value = e instanceof Error ? e.message : String(e);
  }
}
watch([card, canTranslate], loadTranslation);

function play(example: ReviewExample) {
  const scene = sceneOf(example);
  // Im Lückentext stünde das Wort sonst unter dem Video
  if (scene) playScene(typing.value ? { ...scene, text: undefined } : scene);
}

/** Szene läuft in der Karte. Sind Video und Ton aus, bleibt der Knopf für den großen Player. */
const inline = computed(() => canPlay.value && (playback.value.video || playback.value.audioOnly || playback.value.listening));
const cardScene = computed(() => sceneOf(card.value?.examples[0]));
/** Lückentext vor der Antwort: Statt des Worts steht eine Lücke da */
const typing = computed(() => playback.value.typing && !revealed.value);
/** Die Szene ist auf der Karte zu hören */
const audible = computed(() => inline.value && cardScene.value !== null && !sceneFailed.value);
/** Bewertung, die Leertaste und Enter geben. Mit der falschen Form weiß man beim Lernen nach Grundformen das Wort trotzdem. */
const suggested = computed<Rating>(() => {
  if (gaveUp.value || typed.value?.result === "wrong") return "again";
  return typed.value?.result === "form" && card.value?.kind === "form" ? "again" : "good";
});
/** Hörmodus vor der Antwort: nur der Ton, kein Text. Karten ohne Szene bleiben normale Karten. */
const concealed = computed(
  () => canPlay.value && playback.value.listening && cardScene.value !== null && !sceneFailed.value && !revealed.value,
);
/** Das Bild ist zu sehen, dann steht der Satz als Untertitel darin statt auf der Karte */
const subtitled = computed(() => inline.value && cardScene.value !== null && playback.value.video && !concealed.value);
/** So viele Bedeutungen aus dem Wörterbuch stehen direkt unter dem Wort */
const ANSWER_MEANINGS = 3;
/** Was die Vokabel heißt, laut Wörterbuch. Was sie im Satz heißt, steht weiter unten und nur dann hier, wenn das Wörterbuch nichts hat. */
const answer = computed(() => {
  const { meanings = [], baseMeanings = [] } = card.value ?? {};
  const known = meanings.length ? meanings : baseMeanings;
  return known.length ? known.slice(0, ANSWER_MEANINGS).join(", ") : translation.value?.word;
});
/** Szene, die in der Runde als nächste zu hören ist */
const nextInRound = computed(() => upcomingScene(steps.value.slice(1).map(({ kind, word }) => ({ kind, card: word.card }))));
/** Szene der voraussichtlich nächsten Karte */
const nextScene = ref<SceneRequest | null>(null);
watch([card, inline], async () => {
  nextScene.value = null;
  const current = card.value;
  if (!current || !inline.value) return;
  if (steps.value.length) {
    nextScene.value = nextInRound.value;
    return;
  }
  const upcoming = await api.upcomingReview(current.progressId, scope.value, ahead.value).catch(() => null);
  if (card.value === current) nextScene.value = sceneOf(upcoming?.example ?? undefined);
});
/** Satz aus einem Buch, er steht dort, wo sonst das Video ist */
const passage = computed(() => {
  const example = card.value?.examples[0];
  return example && isChapter(example.unitType) ? example : null;
});
const clip = ref<InstanceType<typeof SceneClip> | null>(null);

/** Es gibt noch eine andere Stelle mit Video als die gezeigte */
const hasOther = computed(() => canPlay.value && (card.value?.sceneCount ?? 0) > (cardScene.value ? 1 : 0));
const switching = ref(false);

/** Andere Szene zum selben Wort: Satz, Übersetzung und Video der Karte wechseln zusammen. */
async function otherScene() {
  const current = card.value;
  if (!current || !hasOther.value || switching.value) return;
  switching.value = true;
  error.value = null;
  try {
    const example = await api.otherScene(current.progressId, current.examples[0]?.subtitleId, scope.value);
    if (card.value !== current) return;
    const others = current.examples.filter((entry) => entry.subtitleId !== example.subtitleId);
    card.value = { ...current, examples: [example, ...others].slice(0, 3) };
    if (!inline.value) return play(example);
    // Mit Autoplay startet die neue Szene von selbst
    await nextTick();
    if (!playback.value.autoplay) clip.value?.play();
  } catch (e) {
    if (card.value === current) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    switching.value = false;
  }
}

// Auf dem Handy passt die Karte nicht immer ganz ins Bild: zur Bedeutung scrollen, bei der nächsten Karte wieder nach oben
function reveal() {
  const heard = concealed.value;
  gaveUp.value = typing.value && !typed.value;
  revealed.value = true;
  if (heard && playback.value.autoplay && playback.value.video) clip.value?.playRevealed();
  if (isPhone.value) nextTick(() => document.querySelector(".flash-answer")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}

function onTyped(result: TypedResult, text: string) {
  typed.value = { ...result, text };
  reveal();
}

function replay() {
  if (audible.value) clip.value?.play();
  else if (canPlay.value && card.value?.examples[0]) play(card.value.examples[0]);
}

function onKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
  // Schalter, die per Tastatur ausgewählt sind, reagieren selbst auf Leertaste und Enter
  if (event.target instanceof HTMLElement && event.target.getAttribute("role") === "switch" && [" ", "Enter"].includes(event.key)) return;
  // Solange ein Fenster offen ist, gelten die Tasten nicht der Karte
  if (!card.value || currentScene.value || document.querySelector("dialog[open]")) return;
  // Die Aufgaben einer Runde haben eigene Tasten
  if (task.value) return;
  // Lückentext: Wer lostippt, tippt in die Lücke, auch nach einem Klick auf „Replay“. Kürzel gelten erst nach der Antwort.
  if (typing.value) {
    if (event.key.length === 1 && !(event.key === " " && event.target instanceof HTMLButtonElement)) typedAnswer.value?.focus();
    return;
  }
  // S: Szene zum ersten Beispiel abspielen
  if ((event.key === "s" || event.key === "S") && canPlay.value && card.value.examples[0]?.jellyfinItemId) {
    if (inline.value) clip.value?.play();
    else play(card.value.examples[0]);
    return;
  }
  // O: andere Szene mit demselben Wort
  if ((event.key === "o" || event.key === "O") && hasOther.value) {
    void otherScene();
    return;
  }
  if (!revealed.value && (event.key === " " || event.key === "Enter")) {
    event.preventDefault();
    reveal();
    return;
  }
  // Enter noch vom Tippen gedrückt: nicht gleich bewerten
  if (event.repeat && (event.key === " " || event.key === "Enter")) {
    event.preventDefault();
    return;
  }
  // H: im Hörmodus den Satz mit Lücke zeigen
  if (concealed.value && (event.key === "h" || event.key === "H")) {
    gapShown.value = true;
    return;
  }
  if (introducing.value) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      void nextStep(true);
    }
    return;
  }
  if (revealed.value) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      rate(suggested.value);
      return;
    }
    const button = buttons.find((b) => b.key === event.key);
    if (button) rate(button.rating);
  }
}

async function loadScopeTitle() {
  scopeIsBook.value = false;
  scopeTitle.value = props.jlpt ? t("{jlptName} words from all your media", { jlptName: jlptName.value }) : null;
  if (props.list) {
    const { list } = props;
    const found = (await api.lists().catch(() => [])).find((entry) => entry.id === list);
    if (found) scopeTitle.value = found.name;
  } else if (props.episode) {
    const unit = await api.getMediaUnit(props.episode).catch(() => null);
    scopeIsBook.value = unit !== null && isChapter(unit.type);
    if (unit) scopeTitle.value = `${unit.mediaTitle} · ${unitLabel(unit)}${props.prepare ? t(" · Most useful words") : ""}`;
  } else if (props.series) {
    const media = await api.getMedia(props.series).catch(() => null);
    scopeIsBook.value = media !== null && isBook(media);
    if (media) scopeTitle.value = props.season === undefined ? media.title : `${media.title} · ${seasonLabel(props.season)}`;
  }
}

const back = computed(() => {
  if (props.list) return { label: t("List"), to: { name: "list", params: { id: props.list } } };
  if (props.episode) return { label: scopeIsBook.value ? t("Chapter") : t("Episode"), to: { name: "episode", params: { id: props.episode } } };
  if (props.series) return { label: scopeIsBook.value ? t("Book") : t("Series"), to: { name: "series", params: { id: props.series } } };
  return { label: t("Dashboard"), to: "/" };
});

onMounted(async () => {
  window.addEventListener("keydown", onKey);
  canTranslate.value = (await api.features().catch(() => null))?.translation ?? false;
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  preloadScene(null);
  clearTimeout(dueTimer);
  refreshDueCounts();
});
watch(
  () => [props.episode, props.series, props.season, props.jlpt, props.prepare, props.list, learningMode.value],
  () => {
    loading.value = true;
    ahead.value = null;
    loadScopeTitle();
    loadNext();
  },
  { immediate: true },
);
</script>

<template>
  <div class="review">
    <h1 class="visually-hidden">{{ t("Review") }}</h1>
    <div class="review-head">
      <div>
        <RouterLink :to="back.to" class="muted back">← {{ back.label }}</RouterLink>
        <p v-if="scopeTitle" class="muted">{{ scopeTitle }}</p>
      </div>
      <div class="review-status">
        <span v-if="card && !loading" :class="['state-badges', `state-${card.state}`]">
          <JlptBadge :level="card.jlpt" />
          <span class="badge state-badge">{{ t(stateLabels[card.state]) }}</span>
        </span>
        <div v-if="counts" class="review-counts" :title="t('New · Learning · Review')">
          <span class="count-new">{{ counts.new }}</span>
          <span class="count-learning">{{ counts.learning }}</span>
          <span class="count-review">{{ counts.review }}</span>
        </div>
        <CardOptions />
      </div>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="loading" class="muted">{{ t("Loading …") }}</p>

    <div v-else-if="!card" class="card review-done">
      <h2>{{ reviewedThisSession ? t("Done for now!") : t("Nothing to study right now") }}</h2>
      <p v-if="reviewedThisSession" class="muted">{{ t("{n} card this session.|{n} cards this session.", { n: reviewedThisSession }) }}</p>
      <p v-if="nextDue" class="muted">{{ t("The next card is due {nextDue}.", { nextDue }) }}</p>
      <p v-else-if="jlpt && !extraChoices.length" class="muted">
        {{ t("No more {jlptName} words in your media. Import more episodes or books to find new ones.", { jlptName }) }}
      </p>
      <p v-else-if="list && !extraChoices.length" class="muted">{{ t("No more words to learn in this list.") }}</p>
      <p v-else-if="prepare && !extraChoices.length" class="muted">{{ scopeIsBook ? t("You are ready for this one. Enjoy reading!") : t("You are ready for this one. Enjoy watching!") }}</p>
      <p v-else-if="!extraChoices.length" class="muted">
        {{ t("Press “+ Study” on a series, movie or book to learn its words, or mark single words with “Learn” in an episode or chapter.") }}
      </p>
      <ExamOffer v-if="counts?.exam" :words="counts.exam" :query="$route.query" />
      <div v-if="counts?.brushUp" class="review-extra">
        <RouterLink :to="{ name: 'brush-up', query: $route.query }" class="button">{{ t("Brush up learned words") }}</RouterLink>
      </div>
      <div v-if="counts?.learningSoon" class="review-extra">
        <button type="button" :disabled="busy" @click="reviewSoon">
          {{ t("Repeat {n} card now|Repeat {n} cards now", { n: counts.learningSoon }) }}
        </button>
      </div>
      <template v-if="extraChoices.length">
        <p>{{ t("You have reached today's limit for new words. Learn some more?") }}</p>
        <div class="review-extra">
          <button v-for="count in extraChoices" :key="count" type="button" :disabled="busy" @click="learnExtra(count)">
            {{ t("{n} more word|{n} more words", { n: count }) }}
          </button>
        </div>
      </template>
    </div>

    <TaskCard v-else-if="task" :key="shown" :task="task" :next-scene="canPlay ? nextInRound : null" :busy="busy" @done="(passed) => nextStep(passed)" />

    <article v-else class="card flashcard" :class="{ typing }">
      <SceneClip v-if="inline" ref="clip" :scene="cardScene" :next="nextScene" :audio-only="concealed || !playback.video" :autoplay="playback.autoplay" :large="largePlayer" :concealed="concealed || typing" :has-other="hasOther" :busy="switching" :keep-preloaded="steps.length > 0" @other="otherScene" @failed="sceneFailed = true">
        <template v-if="card.examples[0] && !concealed" #subtitle>
          <SentenceLookup v-if="revealed" :example="card.examples[0]" :can-translate="canTranslate" info-to="#clip-word-info" />
          <SentenceText v-else :example="card.examples[0]" :gap="typing" />
          <p v-if="revealed && translation" class="clip-translation"><TranslatedSentence :translation="translation" /></p>
        </template>
      </SceneClip>
      <!-- Im Bild ist für die Erklärung eines Worts zu wenig Platz -->
      <div v-if="subtitled" id="clip-word-info" />

      <figure v-if="passage" class="book-passage">
        <blockquote>
          <SentenceLookup v-if="revealed" :example="passage" :can-translate="canTranslate" />
          <SentenceText v-else :example="passage" :gap="typing" />
        </blockquote>
      </figure>

      <div v-if="typing" class="flash-front">
        <p v-if="card.examples[0] && !passage && !subtitled" class="flash-sentence typed-sentence"><SentenceText :example="card.examples[0]" gap /></p>
        <TypedAnswer ref="typedAnswer" :key="card.progressId" :card="card" :audible="audible" @checked="onTyped" @replay="replay" />
        <button v-if="canPlay && !inline && cardScene" type="button" class="play scene-button" @click="play(card.examples[0])">▶ {{ t("Watch scene") }}</button>
        <button v-if="hasOther && (!inline || !cardScene)" type="button" class="play scene-button" :disabled="switching" @click="otherScene">⇄ {{ t("Other scene") }}</button>
      </div>
      <div v-else-if="concealed" class="flash-front">
        <p class="flash-listen">{{ t("Which word do you hear?") }}</p>
        <p v-if="gapShown && card.examples[0]" class="flash-sentence"><SentenceText :example="card.examples[0]" gap /></p>
        <button v-else type="button" class="play" @click="gapShown = true">{{ t("Show sentence with a gap") }} <kbd>H</kbd></button>
      </div>
      <div v-else class="flash-front">
        <p v-if="typed" :class="['typed-result', `typed-${typed.result}`]" role="status">
          <template v-if="typed.result === 'correct'"><TextWith text="✓ Correct: {bold}"><template #bold><strong :lang="learningLanguage">{{ typed.text }}</strong></template></TextWith></template>
          <template v-else>
            {{ typed.result === "form" ? t("Right word, but a different form.") : t("✗ Not quite.") }}
            <TextWith text="You typed {typed}, the sentence has {answer}">
              <template #typed><strong :lang="learningLanguage">{{ typed.text }}</strong></template>
              <template #answer><strong><FuriganaText :text="typed.answer" :reading="typed.reading" /></strong></template>
            </TextWith>
          </template>
        </p>
        <!-- Eine Form liest sich wie im Satz, die Grundform hat ihre eigene Lesung -->
        <SentenceText v-if="showFurigana && card.kind === 'form' && card.examples[0]" class="flash-word" :example="card.examples[0]" word-only />
        <FuriganaText
          v-else
          class="flash-word"
          :text="card.text"
          :reading="(revealed || showFurigana) && card.kind === 'lemma' ? card.reading : null"
        />
        <p v-if="revealed && answer" class="flash-answer" :lang="nativeLanguage">{{ answer }}</p>
        <template v-if="card.examples[0] && !passage && !subtitled">
          <SentenceLookup v-if="revealed" class="flash-sentence" :example="card.examples[0]" :can-translate="canTranslate" />
          <p v-else class="flash-sentence"><SentenceText :example="card.examples[0]" /></p>
        </template>
        <!-- Mit Bild ist sie der zweite Untertitel -->
        <p v-if="revealed && translation && !subtitled" class="flash-translation"><TranslatedSentence :translation="translation" /></p>
        <RouterLink
          v-if="revealed && card.examples[0]"
          :to="{ name: 'episode', params: { id: card.examples[0].mediaUnitId } }"
          class="muted source"
        >
          {{ sourceText(card.examples[0].source) }} · {{ positionLabel(card.examples[0].unitType, card.examples[0].startTime) }}
        </RouterLink>
        <button v-if="canPlay && !inline && card.examples[0]?.jellyfinItemId" type="button" class="play scene-button" @click="play(card.examples[0])">
          ▶ {{ t("Watch scene") }} <kbd>S</kbd>
        </button>
        <!-- Sonst steht der Knopf unter dem Video -->
        <button v-if="hasOther && (!inline || !cardScene)" type="button" class="play scene-button" :disabled="switching" @click="otherScene">
          ⇄ {{ t("Other scene") }} <kbd>O</kbd>
        </button>
      </div>

      <div v-if="revealed" class="flash-back">
        <p v-if="card.kind === 'form'" class="flash-base">
          <span class="muted">{{ t("Base form") }}</span>
          <FuriganaText class="flash-base-word" :text="card.baseForm" :reading="card.reading" />
          <span v-if="card.baseMeanings.length">{{ card.baseMeanings.slice(0, 3).join(", ") }}</span>
        </p>
        <p v-if="translation?.word && translation.word !== answer" class="flash-in-sentence">
          <span class="muted">{{ t("In this sentence") }}</span> <strong :lang="nativeLanguage">{{ translation.word }}</strong>
        </p>
        <p v-if="card.grammar" class="grammar">{{ grammarText(card.grammar) }}</p>
        <p v-if="translationError" class="muted hint">{{ t("No translation of the sentence: {translationError}", { translationError }) }}</p>
        <MeaningList v-if="card.meanings.length && (translation || card.meanings.length > ANSWER_MEANINGS)" :meanings="card.meanings" :fits="translation?.fits ?? null" />
        <p v-else-if="!card.meanings.length" class="muted">{{ t("No meaning in the dictionary.") }}</p>

        <KanjiLinks :text="card.baseForm" />
        <SentenceGrammar v-if="card.examples[0]" :subtitle-id="card.examples[0].subtitleId" />

        <p v-for="entry in card.listNotes" :key="entry.list" class="flash-list-note">
          <span class="muted">{{ entry.list }}</span>
          <strong v-if="entry.meanings.length">{{ entry.meanings.join("; ") }}</strong>
          <span v-if="entry.note">{{ entry.note }}</span>
        </p>

        <!-- Mit dem Satz oben höchstens drei: nach Bedeutung, wenn es mehrere gibt, sonst die übrigen Beispiele -->
        <SentenceMeanings :examples="card.examples" :can-translate="canTranslate">
          <ul v-if="card.examples.length > 1" class="flash-examples">
            <li v-for="example in card.examples.slice(1)" :key="example.subtitleId">
              <SentenceLookup :example="example" :can-translate="canTranslate" />
              <RouterLink :to="{ name: 'episode', params: { id: example.mediaUnitId } }" class="muted source">
                {{ sourceText(example.source) }} · {{ positionLabel(example.unitType, example.startTime) }}
              </RouterLink>
              <button v-if="canPlay && example.jellyfinItemId" type="button" class="play" :title="t('Watch scene')" @click="play(example)">▶</button>
            </li>
          </ul>
        </SentenceMeanings>

        <ReportWord :key="card.progressId" :progress-id="card.progressId" :word="card.text" :example="card.examples[0]" />
      </div>

      <div class="flash-actions">
        <template v-if="introducing">
          <button type="button" class="round-known" :disabled="busy" @click="nextStep(true, true)">{{ t("I know this word") }}</button>
          <button type="button" class="round-next primary" :disabled="busy" @click="nextStep(true)">{{ t("Next") }} <kbd>{{ t("Space") }}</kbd></button>
        </template>
        <button v-else-if="!revealed" type="button" :class="['show-answer', { primary: !typing }]" @click="reveal">
          {{ typing ? t("I don't know") : t("Show answer") }} <kbd>{{ t("Space") }}</kbd>
        </button>
        <template v-else>
          <button
            v-for="button in buttons"
            :key="button.rating"
            type="button"
            :class="['rate', `rate-${button.rating}`, { suggested: playback.typing && button.rating === suggested }]"
            :disabled="busy"
            @click="rate(button.rating)"
          >
            <span class="rate-interval">{{ formatInterval(card.intervals[button.rating]) }}</span>
            {{ t(button.label) }}
            <kbd>{{ button.key }}</kbd>
          </button>
        </template>
      </div>
    </article>
  </div>
</template>
