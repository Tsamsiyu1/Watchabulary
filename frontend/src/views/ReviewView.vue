<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

import { api, formatTime, unitLabel, type Rating, type ReviewCard, type ReviewCounts, type ReviewExample } from "../api/client";
import JlptBadge from "../components/JlptBadge.vue";
import FuriganaText from "../components/FuriganaText.vue";
import { currentScene, playScene } from "../scene";
import { learningMode, refreshDueCounts } from "../settings";

const props = defineProps<{ episode: number | null }>();

const card = ref<ReviewCard | null>(null);
const counts = ref<ReviewCounts | null>(null);
const revealed = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);
const episodeTitle = ref<string | null>(null);
const reviewedThisSession = ref(0);

const buttons: { rating: Rating; label: string; key: string }[] = [
  { rating: "again", label: "Nochmal", key: "1" },
  { rating: "hard", label: "Schwer", key: "2" },
  { rating: "good", label: "Gut", key: "3" },
  { rating: "easy", label: "Einfach", key: "4" },
];

const stateLabels: Record<ReviewCard["state"], string> = {
  new: "Neu",
  learning: "Lernen",
  review: "Wiederholung",
  relearning: "Neu lernen",
};

async function loadNext() {
  error.value = null;
  try {
    const next = await api.nextReview(props.episode);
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

/** Abstand bis zur nächsten Fälligkeit, kurz wie in Anki: "1 Min", "10 Min", "4 T", "2 Mon". */
function formatInterval(iso: string): string {
  const minutes = Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
  if (minutes < 60) return `${minutes} Min`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)} Std`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)} T`;
  if (days < 365) return `${Math.round(days / 30)} Mon`;
  return `${(days / 365).toFixed(1).replace(".", ",")} J`;
}

const nextDue = computed(() => {
  const at = counts.value?.nextDueAt;
  if (!at) return null;
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? `heute um ${date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr`
    : date.toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
});

/** Satz in drei Teile, damit das gelernte Wort hervorgehoben werden kann. */
const split = (text: string, start: number, end: number) => [text.slice(0, start), text.slice(start, end), text.slice(end)];

function play(example: ReviewExample) {
  if (!example.jellyfinItemId) return;
  playScene({
    itemId: example.jellyfinItemId,
    mediaSourceId: example.jellyfinMediaSourceId,
    title: example.source,
    startTime: example.startTime,
    endTime: example.endTime,
    text: example.text,
  });
}

function onKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!card.value || currentScene.value) return;
  // S: Szene zum ersten Beispiel abspielen
  if ((event.key === "s" || event.key === "S") && card.value.examples[0]?.jellyfinItemId) {
    play(card.value.examples[0]);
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

async function loadEpisodeTitle() {
  episodeTitle.value = null;
  if (!props.episode) return;
  const unit = await api.getMediaUnit(props.episode).catch(() => null);
  if (unit) episodeTitle.value = `${unit.mediaTitle} · ${unitLabel(unit)}`;
}

onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  refreshDueCounts();
});
watch(
  () => [props.episode, learningMode.value],
  () => {
    loading.value = true;
    loadEpisodeTitle();
    loadNext();
  },
  { immediate: true },
);
</script>

<template>
  <div class="review">
    <div class="review-head">
      <div>
        <RouterLink :to="episode ? { name: 'episode', params: { id: episode } } : '/'" class="muted back">
          ← {{ episode ? "Episode" : "Bibliothek" }}
        </RouterLink>
        <h1>Lernen</h1>
        <p class="muted">
          {{ episodeTitle ?? "Alle Vokabeln" }} · {{ learningMode === "form" ? "jede Form einzeln" : "nach Grundform" }}
        </p>
      </div>
      <div v-if="counts" class="review-counts" title="Neu · Lernen · Wiederholen">
        <span class="count-new">{{ counts.new }}</span>
        <span class="count-learning">{{ counts.learning }}</span>
        <span class="count-review">{{ counts.review }}</span>
      </div>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="loading" class="muted">Lädt …</p>

    <div v-else-if="!card" class="card review-done">
      <h2>{{ reviewedThisSession ? "Geschafft für jetzt!" : "Gerade nichts zu lernen" }}</h2>
      <p v-if="reviewedThisSession" class="muted">{{ reviewedThisSession }} Karten in dieser Runde.</p>
      <p v-if="nextDue" class="muted">Die nächste Karte ist {{ nextDue }} fällig.</p>
      <p v-else class="muted">
        Markiere in einer Episode Wörter mit „Lerne ich“ oder nimm mit „Alle in den Trainer“ die ganze Episode auf.
      </p>
    </div>

    <article v-else class="card flashcard" :class="`state-${card.state}`">
      <span class="state-badges">
        <JlptBadge :level="card.jlpt" />
        <span class="badge state-badge">{{ stateLabels[card.state] }}</span>
      </span>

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
        <RouterLink
          v-if="revealed && card.examples[0]"
          :to="{ name: 'episode', params: { id: card.examples[0].mediaUnitId } }"
          class="muted source"
        >
          {{ card.examples[0].source }} · {{ formatTime(card.examples[0].startTime) }}
        </RouterLink>
        <button v-if="card.examples[0]?.jellyfinItemId" type="button" class="play scene-button" @click="play(card.examples[0])">
          ▶ Szene ansehen <kbd>S</kbd>
        </button>
      </div>

      <div v-if="revealed" class="flash-back">
        <p v-if="card.kind === 'form' && (card.text !== card.baseForm || card.reading)" class="flash-base" lang="ja">
          <template v-if="card.text !== card.baseForm">Grundform </template>
          <FuriganaText :text="card.baseForm" :reading="card.reading" />
        </p>
        <p v-if="card.grammar" class="grammar">{{ card.grammar }}</p>
        <ol v-if="card.meanings.length" class="flash-meanings">
          <li v-for="meaning in card.meanings.slice(0, 5)" :key="meaning">{{ meaning }}</li>
        </ol>
        <p v-else class="muted">Keine Bedeutung im Wörterbuch.</p>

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
            <button v-if="example.jellyfinItemId" type="button" class="play" title="Szene ansehen" @click="play(example)">▶</button>
          </li>
        </ul>
      </div>

      <div class="flash-actions">
        <button v-if="!revealed" type="button" class="primary show-answer" @click="revealed = true">
          Antwort zeigen <kbd>Leertaste</kbd>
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
