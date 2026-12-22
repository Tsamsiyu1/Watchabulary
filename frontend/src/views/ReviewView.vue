<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { api, formatTime, seasonLabel, unitLabel, type LineTranslation, type Rating, type ReviewCard, type ReviewCounts, type ReviewExample, type SceneRequest } from "../api/client";
import JlptBadge from "../components/JlptBadge.vue";
import FuriganaText from "../components/FuriganaText.vue";
import PlaybackSwitches from "../components/PlaybackSwitches.vue";
import SceneClip from "../components/SceneClip.vue";
import { authConfig, currentUser } from "../auth";
import { playback } from "../playback";
import { currentScene, playScene } from "../scene";
import { learningMode, refreshDueCounts } from "../settings";

const props = defineProps<{
  episode: number | null;
  series: number | null;
  /** Staffel der Serie, null = Folgen ohne Staffel, undefined = alle */
  season?: number | null;
}>();

const card = ref<ReviewCard | null>(null);
const counts = ref<ReviewCounts | null>(null);
const revealed = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
/** Name der Folge, Staffel oder Serie, auf die sich das Lernen beschränkt */
const scopeTitle = ref<string | null>(null);
const reviewedThisSession = ref(0);

const buttons: { rating: Rating; label: string; key: string }[] = [
  { rating: "again", label: "Again", key: "1" },
  { rating: "hard", label: "Hard", key: "2" },
  { rating: "good", label: "Good", key: "3" },
  { rating: "easy", label: "Easy", key: "4" },
];

const stateLabels: Record<ReviewCard["state"], string> = {
  new: "New",
  learning: "Learning",
  review: "Review",
  relearning: "Relearning",
};

async function loadNext() {
  error.value = null;
  try {
    const next = await api.nextReview({ mediaUnitId: props.episode, mediaId: props.series, season: props.season });
    card.value = next.card;
    counts.value = next.counts;
    revealed.value = false;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function answer(rating: Rating) {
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
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)} d`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}

const nextDue = computed(() => {
  const at = counts.value?.nextDueAt;
  if (!at) return null;
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? `today at ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : `on ${date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}`;
});

/** Satz in drei Teile, damit das gelernte Wort hervorgehoben werden kann. */
const split = (text: string, start: number, end: number) => [text.slice(0, start), text.slice(start, end), text.slice(end)];

function sceneOf(example: ReviewExample | undefined): SceneRequest | null {
  if (!example?.jellyfinItemId) return null;
  return {
    itemId: example.jellyfinItemId,
    mediaSourceId: example.jellyfinMediaSourceId,
    title: example.source,
    startTime: example.startTime,
    endTime: example.endTime,
    text: example.text,
  };
}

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
  if (!example || !canTranslate.value) return;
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
  if (scene) playScene(scene);
}

const canPlay = computed(() => Boolean(authConfig.value.jellyfin && currentUser.value?.jellyfinLinked));
/** Szene läuft in der Karte. Sind Video und Ton aus, bleibt der Knopf für den großen Player. */
const inline = computed(() => canPlay.value && (playback.value.video || playback.value.audioOnly));
const cardScene = computed(() => sceneOf(card.value?.examples[0]));
const clip = ref<InstanceType<typeof SceneClip> | null>(null);

function onKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
  // Schalter, die per Tastatur ausgewählt sind, reagieren selbst auf Leertaste und Enter
  if (event.target instanceof HTMLElement && event.target.getAttribute("role") === "switch" && [" ", "Enter"].includes(event.key)) return;
  if (!card.value || currentScene.value) return;
  // S: Szene zum ersten Beispiel abspielen
  if ((event.key === "s" || event.key === "S") && card.value.examples[0]?.jellyfinItemId) {
    if (inline.value) clip.value?.play();
    else play(card.value.examples[0]);
    return;
  }
  if (!revealed.value && (event.key === " " || event.key === "Enter")) {
    event.preventDefault();
    revealed.value = true;
    return;
  }
  if (revealed.value) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      answer("good");
      return;
    }
    const button = buttons.find((b) => b.key === event.key);
    if (button) answer(button.rating);
  }
}

async function loadScopeTitle() {
  scopeTitle.value = null;
  if (props.episode) {
    const unit = await api.getMediaUnit(props.episode).catch(() => null);
    if (unit) scopeTitle.value = `${unit.mediaTitle} · ${unitLabel(unit)}`;
  } else if (props.series) {
    const media = await api.getMedia(props.series).catch(() => null);
    if (media) scopeTitle.value = props.season === undefined ? media.title : `${media.title} · ${seasonLabel(props.season)}`;
  }
}

const back = computed(() => {
  if (props.episode) return { label: "Episode", to: { name: "episode", params: { id: props.episode } } };
  if (props.series) return { label: "Series", to: { name: "series", params: { id: props.series } } };
  return { label: "Library", to: "/" };
});

onMounted(async () => {
  window.addEventListener("keydown", onKey);
  canTranslate.value = (await api.features().catch(() => null))?.translation ?? false;
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  refreshDueCounts();
});
watch(
  () => [props.episode, props.series, props.season, learningMode.value],
  () => {
    loading.value = true;
    loadScopeTitle();
    loadNext();
  },
  { immediate: true },
);
</script>

<template>
  <div class="review">
    <div class="review-head">
      <div>
        <RouterLink :to="back.to" class="muted back">← {{ back.label }}</RouterLink>
        <h1>Review</h1>
        <p class="muted">
          {{ scopeTitle ?? "All words" }} · {{ learningMode === "form" ? "each form separately" : "by base form" }}
        </p>
      </div>
      <div v-if="counts" class="review-counts" title="New · Learning · Review">
        <span class="count-new">{{ counts.new }}</span>
        <span class="count-learning">{{ counts.learning }}</span>
        <span class="count-review">{{ counts.review }}</span>
      </div>
    </div>

    <PlaybackSwitches v-if="canPlay" />

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="loading" class="muted">Loading …</p>

    <div v-else-if="!card" class="card review-done">
      <h2>{{ reviewedThisSession ? "Done for now!" : "Nothing to study right now" }}</h2>
      <p v-if="reviewedThisSession" class="muted">{{ reviewedThisSession }} {{ reviewedThisSession === 1 ? "card" : "cards" }} this session.</p>
      <p v-if="nextDue" class="muted">The next card is due {{ nextDue }}.</p>
      <p v-else class="muted">
        In an episode, mark words with “Learn”, or add a whole episode, season or series with “Add all new to trainer”.
      </p>
    </div>

    <article v-else class="card flashcard" :class="`state-${card.state}`">
      <span class="state-badges">
        <JlptBadge :level="card.jlpt" />
        <span class="badge state-badge">{{ stateLabels[card.state] }}</span>
      </span>

      <SceneClip v-if="inline" ref="clip" :scene="cardScene" :audio-only="playback.audioOnly" :autoplay="playback.autoplay" />

      <div class="flash-front">
        <FuriganaText
          class="flash-word"
          :text="card.text"
          :reading="revealed && card.kind === 'lemma' ? card.reading : null"
        />
        <p v-if="card.examples[0]" class="flash-sentence" lang="ja">
          <template v-for="(part, i) in split(card.examples[0].text, card.examples[0].positionStart, card.examples[0].positionEnd)" :key="i">
            <mark v-if="i === 1">{{ part }}</mark><template v-else>{{ part }}</template>
          </template>
        </p>
        <p v-if="revealed && translation" class="flash-translation" lang="en">{{ translation.sentence }}</p>
        <RouterLink
          v-if="revealed && card.examples[0]"
          :to="{ name: 'episode', params: { id: card.examples[0].mediaUnitId } }"
          class="muted source"
        >
          {{ card.examples[0].source }} · {{ formatTime(card.examples[0].startTime) }}
        </RouterLink>
        <button v-if="!inline && card.examples[0]?.jellyfinItemId" type="button" class="play scene-button" @click="play(card.examples[0])">
          ▶ Watch scene <kbd>S</kbd>
        </button>
      </div>

      <div v-if="revealed" class="flash-back">
        <p v-if="card.kind === 'form' && (card.text !== card.baseForm || card.reading)" class="flash-base" lang="ja">
          <template v-if="card.text !== card.baseForm">Base form </template>
          <FuriganaText :text="card.baseForm" :reading="card.reading" />
          <span v-if="card.baseMeanings.length" class="muted" lang="en">&ensp;{{ card.baseMeanings.slice(0, 3).join(", ") }}</span>
        </p>
        <p v-if="card.grammar" class="grammar">{{ card.grammar }}</p>
        <p v-if="translation" class="flash-in-sentence" lang="en">
          <span class="muted">In this sentence</span> <strong>{{ translation.word }}</strong>
        </p>
        <p v-else-if="translationError" class="muted hint">No translation of the sentence: {{ translationError }}</p>
        <ol v-if="card.meanings.length" class="flash-meanings">
          <li v-for="meaning in card.meanings.slice(0, 5)" :key="meaning">{{ meaning }}</li>
        </ol>
        <p v-else class="muted">No meaning in the dictionary.</p>

        <ul v-if="card.examples.length > 1" class="flash-examples">
          <li v-for="example in card.examples.slice(1)" :key="example.subtitleId">
            <span lang="ja">
              <template v-for="(part, i) in split(example.text, example.positionStart, example.positionEnd)" :key="i">
                <mark v-if="i === 1">{{ part }}</mark><template v-else>{{ part }}</template>
              </template>
            </span>
            <RouterLink :to="{ name: 'episode', params: { id: example.mediaUnitId } }" class="muted source">
              {{ example.source }} · {{ formatTime(example.startTime) }}
            </RouterLink>
            <button v-if="example.jellyfinItemId" type="button" class="play" title="Watch scene" @click="play(example)">▶</button>
          </li>
        </ul>
      </div>

      <div class="flash-actions">
        <button v-if="!revealed" type="button" class="primary show-answer" @click="revealed = true">
          Show answer <kbd>Space</kbd>
        </button>
        <template v-else>
          <button
            v-for="button in buttons"
            :key="button.rating"
            type="button"
            :class="['rate', `rate-${button.rating}`]"
            :disabled="busy"
            @click="answer(button.rating)"
          >
            <span class="rate-interval">{{ formatInterval(card.intervals[button.rating]) }}</span>
            {{ button.label }}
            <kbd>{{ button.key }}</kbd>
          </button>
        </template>
      </div>
    </article>
  </div>
</template>
