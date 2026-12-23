<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";

import { api, formatTime, unitLabel, type ProgressStatus, type SentenceWord, type Stage, type SubtitleLine } from "../api/client";
import SentenceText from "../components/SentenceText.vue";
import WordInfo from "../components/WordInfo.vue";
import { showFurigana } from "../furigana";
import { learningLanguage, learningMode, refreshDueCounts } from "../settings";
import { videosAllowed } from "../videos";
import { useEpisodePlayback, videoQualities, watchQuality } from "../watching";
import TextWith from "../components/TextWith.vue";
import { t } from "../i18n";

/** Eine ganze Folge schauen. Die Wörter im Untertitel lassen sich anklicken und zum Lernen aufnehmen. */
const props = defineProps<{ id: number }>();
const route = useRoute();

const unit = ref<Awaited<ReturnType<typeof api.getMediaUnit>> | null>(null);
const lines = shallowRef<SubtitleLine[]>([]);
const loadError = ref<string | null>(null);
const canTranslate = ref(false);

const stage = ref<HTMLElement | null>(null);
const video = ref<HTMLVideoElement | null>(null);
const { error, loading, playing, time, duration, maxQuality, open, close, play, seek, events } = useEpisodePlayback(video, () => props.id);

// --- Untertitel --------------------------------------------------------

const showSubtitles = ref(true);
/** Zeilen, die gerade zu sehen sind. Reden zwei gleichzeitig, sind es mehrere. */
const shown = shallowRef<SubtitleLine[]>([]);
/** So viele Zeilen im Voraus holt der Player die Wörter, damit sie sofort anklickbar sind */
const WORDS_AHEAD = 3;
const words = shallowReactive(new Map<number, SentenceWord[]>());
const requested = new Set<number>();

function loadWords(id: number) {
  if (requested.has(id)) return;
  requested.add(id);
  const mode = learningMode.value;
  api.sentenceWords(id).then(
    (found) => mode === learningMode.value && words.set(id, found),
    // Beim nächsten Mal noch einmal versuchen, bis dahin ist die Zeile nur Text
    () => requested.delete(id),
  );
}

function updateLines() {
  const ms = (video.value?.seeking ? time.value : (video.value?.currentTime ?? 0)) * 1000;
  const now = lines.value.filter((line) => line.startTime <= ms && ms < line.endTime);
  if (now.length === shown.value.length && now.every((line, i) => line === shown.value[i])) return;
  shown.value = now;
}

/** Nummer der letzten Zeile, die bei `ms` schon begonnen hat, -1 vor der ersten */
const lineAt = (ms: number) => lines.value.filter((line) => line.startTime <= ms).length - 1;

watch([shown, lines], () => {
  const current = Math.max(0, lineAt(time.value * 1000));
  for (const line of [...shown.value, ...lines.value.slice(current, current + 1 + WORDS_AHEAD)]) loadWords(line.id);
});

// timeupdate kommt nur etwa viermal pro Sekunde, das wäre für Untertitel zu ungenau
let frame = 0;
function tick() {
  updateLines();
  frame = playing.value ? requestAnimationFrame(tick) : 0;
}
watch(playing, (on) => on && !frame && tick());
watch([time, lines], updateLines);

function goToLine(step: -1 | 1) {
  const ms = time.value * 1000;
  let index = lineAt(ms);
  // Mitten in der Zeile geht es zuerst an ihren Anfang zurück
  if (step === 1 || index < 0 || ms - lines.value[index].startTime < 1500) index += step;
  const line = lines.value[Math.max(0, index)];
  if (line) jump(line.startTime / 1000 + 0.01);
}

// --- Wörter ------------------------------------------------------------

const selected = shallowRef<{ word: SentenceWord; line: SubtitleLine } | null>(null);
const wordError = ref<string | null>(null);
/** Gerade hier geänderte Wörter und ihr Stand davor, zum Zurücknehmen */
const before = shallowReactive(new Map<number, Stage>());
const saving = ref(false);
/** Beim Schließen des Wortes weiterspielen, wenn das Video dafür angehalten wurde */
let resume = false;

function select(word: SentenceWord, line: SubtitleLine) {
  if (selected.value?.word === word) return deselect();
  wordError.value = null;
  if (!selected.value) resume = playing.value;
  video.value?.pause();
  selected.value = { word, line };
}

function deselect() {
  selected.value = null;
  if (resume) play();
  resume = false;
}

async function setStatus(word: SentenceWord, status: ProgressStatus) {
  saving.value = true;
  wordError.value = null;
  try {
    const { stage: next } = await api.setProgress(word.kind, word.id, status);
    if (before.has(word.id)) before.delete(word.id);
    else before.set(word.id, word.stage);
    // Dasselbe Wort kann in anderen Zeilen schon geladen sein
    for (const [id, list] of words) {
      if (list.some((entry) => entry.id === word.id)) words.set(id, list.map((entry) => (entry.id === word.id ? { ...entry, stage: next } : entry)));
    }
    const open = selected.value;
    const updated = open && words.get(open.line.id)?.find((entry) => entry.start === open.word.start);
    if (open && updated) selected.value = { ...open, word: updated };
    void refreshDueCounts().catch(() => {});
  } catch (e) {
    wordError.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

const statusOf: Record<Stage, ProgressStatus> = { new: "new", ignored: "ignored", planned: "learning", learning: "learning", learned: "known" };
const undo = (word: SentenceWord) => setStatus(word, statusOf[before.get(word.id) ?? "new"]);

// --- Bedienung ---------------------------------------------------------

function toggle() {
  if (!playing.value) {
    selected.value = null;
    resume = false;
    if (error.value) return void open({ from: time.value });
    return play();
  }
  video.value?.pause();
}

function jump(seconds: number) {
  if (selected.value) deselect();
  seek(seconds);
}

const muted = ref(false);

/** Vollbild. Das iPhone kennt es nur für das nackte Video ohne unsere Untertitel, dort füllt der Player das Fenster. */
const full = ref(false);
async function toggleFull() {
  const on = !full.value;
  full.value = on;
  if (!document.fullscreenEnabled) return;
  if (!on) return void document.exitFullscreen().catch(() => {});
  await stage.value?.requestFullscreen().catch(() => {});
  // Am Handy gleich quer, wo der Browser das kann
  const orientation = screen.orientation as ScreenOrientation & { lock?: (to: string) => Promise<void> };
  await orientation.lock?.("landscape").catch(() => {});
}
const onFullscreenChange = () => (full.value = document.fullscreenElement === stage.value);

/** Im Vollbild verschwindet die Leiste, solange sich nichts tut */
const IDLE_MS = 3000;
const idle = ref(false);
let idleTimer = 0;
function wake() {
  idle.value = false;
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => (idle.value = true), IDLE_MS);
}
const barHidden = computed(() => full.value && idle.value && playing.value);

let touchWoke = false;
function onPointerDown(event: PointerEvent) {
  // Der erste Tipp im Vollbild holt nur die Leiste zurück
  touchWoke = event.pointerType === "touch" && barHidden.value;
  wake();
}
function onVideoClick() {
  if (touchWoke) return void (touchWoke = false);
  if (selected.value) return deselect();
  toggle();
}

const keys: Record<string, () => void> = {
  " ": toggle,
  arrowleft: () => jump(time.value - 5),
  arrowright: () => jump(time.value + 5),
  a: () => goToLine(-1),
  d: () => goToLine(1),
  s: () => (showSubtitles.value = !showSubtitles.value),
  f: () => void toggleFull(),
  m: () => (muted.value = !muted.value),
};

function onKey(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // Solange ein Fenster offen ist (Kanji), gelten die Tasten nicht dem Video
  if (document.querySelector("dialog[open]")) return;
  wake();
  if (event.key === "Escape") {
    if (selected.value) deselect();
    else if (full.value) void toggleFull();
    return;
  }
  const target = event.target as HTMLElement;
  if (target.closest("input, select, textarea") || (event.key === " " && target.closest("button, a"))) return;
  const action = keys[event.key.toLowerCase()];
  if (!action) return;
  event.preventDefault();
  action();
}

/** Nach einem Mausklick sollen die Tasten wieder das Video steuern statt den Knopf */
const blur = (event: Event) => (event.currentTarget as HTMLElement).blur();

const qualities = computed(() => videoQualities.slice(0, videoQualities.indexOf(maxQuality.value) + 1));

// --- Laden -------------------------------------------------------------

async function load() {
  close();
  loadError.value = null;
  unit.value = null;
  lines.value = [];
  selected.value = null;
  const { id } = props;
  try {
    const [unitData, lineData] = await Promise.all([api.getMediaUnit(id), api.getLines(id)]);
    if (id !== props.id) return;
    unit.value = unitData;
    lines.value = lineData;
  } catch (e) {
    if (id === props.id) loadError.value = e instanceof Error ? e.message : String(e);
  }
}

/** Mit ?t=83 beginnt die Folge dort */
const startAt = () => (/^\d+$/.test(String(route.query.t)) ? Number(route.query.t) : undefined);

// Das <video> gibt es erst, wenn die Folge geladen ist. Ohne erlaubte Videos (Konto, mobile Daten) lädt nichts.
watch(video, (el) => {
  if (el) void open({ from: startAt() });
  else close();
});
watch(() => props.id, load, { immediate: true });
watch(learningMode, () => {
  // Formen und Grundformen haben einen eigenen Lernstand
  words.clear();
  requested.clear();
  before.clear();
  selected.value = null;
  for (const line of shown.value) loadWords(line.id);
});

onMounted(async () => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  canTranslate.value = (await api.features().catch(() => null))?.translation ?? false;
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  document.removeEventListener("fullscreenchange", onFullscreenChange);
  cancelAnimationFrame(frame);
  clearTimeout(idleTimer);
});
</script>

<template>
  <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
  <div v-else-if="unit" class="watch">
    <RouterLink :to="{ name: 'episode', params: { id } }" class="muted back">← {{ unit.mediaTitle }} · {{ unitLabel(unit) }}</RouterLink>

    <p v-if="!videosAllowed" class="card">
      <TextWith text="Videos are turned off on this device right now. You can change that under {link} → “Videos”."><template #link><RouterLink :to="{ name: 'account' }">{{ t("Account") }}</RouterLink></template></TextWith>
    </p>
    <p v-else-if="!unit.watchable" class="card">
      {{ unit.jellyfinItemId ? t("Your account cannot watch whole episodes. An admin can allow it.") : t("There is no video for this title.") }}
    </p>
    <div
      v-else
      ref="stage"
      :class="['watch-stage', { full, 'bar-hidden': barHidden }]"
      @pointerdown.capture="onPointerDown"
      @pointermove="wake"
    >
      <div class="watch-video">
        <video ref="video" playsinline :muted="muted" @click="onVideoClick" v-on="events" />
        <button v-if="!playing && !loading && !error && !selected" type="button" class="watch-play" :aria-label="t('Play')" @click="toggle">▶</button>
        <p v-if="loading && !error" class="scene-status">{{ t("Loading video …") }}</p>
        <div v-if="error" class="scene-status error" role="alert">
          <p>{{ error }}</p>
          <button type="button" @click="open({ from: time })">{{ t("Try again") }}</button>
        </div>
      </div>

      <div v-if="showSubtitles || selected" class="watch-lines">
        <WordInfo v-if="selected" :word="selected.word" :subtitle-id="selected.line.id" :can-translate="canTranslate" @close="deselect">
          <div v-if="selected.word.meanings.length && !selected.word.functionWord" class="watch-word-actions">
            <template v-if="['new', 'ignored'].includes(selected.word.stage)">
              <button type="button" class="primary" :disabled="saving" @click="setStatus(selected.word, 'learning')">{{ t("+ Learn") }}</button>
              <button type="button" :disabled="saving" :title="t('Mark as learned, don\'t review it')" @click="setStatus(selected.word, 'known')">{{ t("Know it") }}</button>
            </template>
            <template v-else>
              <span class="watch-word-stage" role="status">✓ {{ selected.word.stage === "learned" ? t("Learned") : t("In your trainer") }}</span>
              <button v-if="before.has(selected.word.id)" type="button" :disabled="saving" @click="undo(selected.word)">{{ t("Undo") }}</button>
            </template>
          </div>
          <p v-if="wordError" class="error" role="alert">{{ wordError }}</p>
        </WordInfo>
        <p v-for="line in shown" :key="line.id" class="watch-line">
          <SentenceText
            :example="line"
            :words="words.get(line.id)"
            :selected="selected?.line.id === line.id ? selected.word : null"
            @select="select($event, line)"
          />
        </p>
      </div>

      <div class="watch-bar">
        <input
          type="range"
          min="0"
          :max="duration"
          step="1"
          :value="time"
          :style="{ '--played': `${duration ? (time / duration) * 100 : 0}%` }"
          :aria-label="t('Position')"
          :aria-valuetext="formatTime(time * 1000)"
          @change="blur"
          @input="jump(Number(($event.target as HTMLInputElement).value))"
        />
        <div class="watch-buttons" @click="($event.target as HTMLElement).closest('button')?.blur()">
          <button type="button" :aria-label="playing ? t('Pause') : t('Play')" :title="playing ? t('Pause (Space)') : t('Play (Space)')" @click="toggle">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M7 4.5v15l12-7.5z'" /></svg>
          </button>
          <button type="button" :aria-label="t('Previous line')" :title="t('Repeat or previous line (A)')" @click="goToLine(-1)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.5v14H6zM19 5v14L9 12z" /></svg>
          </button>
          <button type="button" :aria-label="t('Next line')" :title="t('Next line (D)')" @click="goToLine(1)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM5 5v14l10-7z" /></svg>
          </button>
          <span class="watch-time">{{ formatTime(time * 1000) }} / {{ formatTime(duration * 1000) }}</span>
          <button type="button" class="watch-text-button" :aria-pressed="showSubtitles" :title="t('Subtitles (S)')" @click="showSubtitles = !showSubtitles">{{ t("Subtitles") }}</button>
          <button v-if="learningLanguage === 'ja'" type="button" class="watch-text-button" :aria-pressed="showFurigana" :title="t('Readings above kanji')" @click="showFurigana = !showFurigana">
            {{ t("Furigana") }}
          </button>
          <select v-model="watchQuality" :aria-label="t('Video quality on this device')" :title="t('Video quality on this device')" @change="blur">
            <option value="auto">{{ t("Auto") }}</option>
            <option v-for="quality in qualities" :key="quality" :value="quality">{{ quality === "original" ? t("Original") : quality }}</option>
          </select>
          <button type="button" :aria-label="muted ? t('Sound on') : t('Mute')" :title="muted ? t('Sound on (M)') : t('Mute (M)')" @click="muted = !muted">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z" />
              <path :d="muted ? 'M15 9.5l5 5m0-5l-5 5' : 'M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
          <button type="button" :aria-label="full ? t('Exit full screen') : t('Full screen')" :title="full ? t('Exit full screen (F)') : t('Full screen (F)')" @click="toggleFull">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path :d="full ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'" fill="none" stroke="currentColor" stroke-width="2" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
  <p v-else class="muted">{{ t("Loading …") }}</p>
</template>
