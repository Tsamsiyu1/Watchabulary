<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";

import { positionLabel, type ExamTask, type SceneRequest, type TypedResult } from "../api/client";
import { showFurigana } from "../furigana";
import { sourceText, t } from "../i18n";
import { isPhone } from "../layout";
import { playback, preloadScene } from "../playback";
import { readingOf } from "../reading";
import { currentScene, sceneOf } from "../scene";
import { largePlayer, nativeLanguage } from "../settings";
import { canPlay } from "../videos";
import FuriganaText from "./FuriganaText.vue";
import ReportWord from "./ReportWord.vue";
import SceneClip from "./SceneClip.vue";
import SentenceText from "./SentenceText.vue";
import TypedAnswer from "./TypedAnswer.vue";

/** Aufgabe zu einem Wort, danach die Lösung: in der Prüfung und beim Lernen neuer Wörter. Je Aufgabe neu anlegen (key). */
const props = defineProps<{
  task: ExamTask;
  /** Das Ergebnis wird gerade gespeichert */
  busy: boolean;
  /** Beschriftung des Knopfs nach der Antwort, sonst „Next“ */
  nextLabel?: string;
  /** Szene der nächsten Aufgabe zum Hören, wird im Hintergrund geladen. Verwerfen muss sie, wer die Aufgaben zeigt. */
  nextScene?: SceneRequest | null;
}>();
/** given: was gewählt oder getippt wurde, null bei „Weiß ich nicht“ */
const emit = defineEmits<{ done: [passed: boolean, given: string | null] }>();

interface Outcome {
  passed: boolean;
  /** Was gewählt oder getippt wurde, null bei „Weiß ich nicht“ */
  given: string | null;
  /** Gewählte Antwort */
  choice: number | null;
  typed: TypedResult | null;
}

const outcome = ref<Outcome | null>(null);
const typedAnswer = ref<InstanceType<typeof TypedAnswer> | null>(null);
const nextButton = ref<HTMLButtonElement | null>(null);
const example = computed(() => props.task.card.examples[0]);

/** Szene dazu hören oder sehen: das fehlende Wort tippen oder die Bedeutung des Satzes wählen */
const sceneWord = computed(() => props.task.kind === "listenWord" || props.task.kind === "watchWord");
const sceneSentence = computed(() => props.task.kind === "listenSentence" || props.task.kind === "watchSentence");
/** Mit Bild schon vor der Antwort */
const watching = computed(() => props.task.kind === "watchWord" || props.task.kind === "watchSentence");
const typing = computed(() => props.task.kind === "gap" || sceneWord.value);
const clip = ref<InstanceType<typeof SceneClip> | null>(null);
/** Hörverständnis: die Szene dazu, null auch, wenn Videos inzwischen aus sind */
const scene = computed(() => ((sceneWord.value || sceneSentence.value) && canPlay.value ? sceneOf(example.value) : null));
const sceneFailed = ref(false);
/** Die Szene ist zu hören. Sonst wird aus der Aufgabe ein Lückentext mit Bedeutung oder eine Frage zum geschriebenen Satz. */
const audible = computed(() => scene.value !== null && !sceneFailed.value);
/** Nur zu hören: Hörverständnis vor der Antwort, oder das Bild ist abgeschaltet */
const audioOnly = computed(() => sceneFailed.value || (!watching.value && (!outcome.value || !playback.value.video)));
/** Der Satz steht als Untertitel im Bild statt darunter */
const subtitled = computed(() => scene.value !== null && !audioOnly.value);

const question = computed(() => {
  if (props.task.kind === "meaning") return t("What does this word mean?");
  if (sceneSentence.value) return !audible.value ? t("What does this sentence mean?") : watching.value ? t("Watch: what does the sentence mean?") : t("Listen: what does the sentence mean?");
  if (sceneWord.value && audible.value) return watching.value ? t("Watch: which word is missing?") : t("Listen: which word is missing?");
  return example.value ? t("Which word is missing?") : t("Which word is it?");
});

async function show(result: Outcome) {
  outcome.value = result;
  await nextTick();
  // Enter geht dann weiter
  nextButton.value?.focus({ preventScroll: !isPhone.value });
}

function choose(index: number) {
  if (outcome.value || !props.task.options[index]) return;
  void show({ passed: index === props.task.answer, given: props.task.options[index].text, choice: index, typed: null });
}

function onTyped(typed: TypedResult, given: string) {
  // Beim Lernen nach Grundformen kennt man das Wort auch mit einer anderen Form
  const passed = typed.result === "correct" || (typed.result === "form" && props.task.card.kind === "lemma");
  void show({ passed, given, choice: null, typed });
}

const giveUp = () => show({ passed: false, given: null, choice: null, typed: null });

function onKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
  if (currentScene.value || document.querySelector("dialog[open]")) return;
  if (scene.value && (outcome.value || !typing.value) && event.key.toLowerCase() === "s") return clip.value?.play();
  if (outcome.value) return;
  if (typing.value) {
    if (event.key.length === 1 && event.key !== " ") typedAnswer.value?.focus();
  } else if (/^[1-9]$/.test(event.key)) choose(Number(event.key) - 1);
}

/** Enter noch vom Tippen gedrückt: nicht gleich weitergehen */
const ignoreRepeat = (event: KeyboardEvent) => event.repeat && event.preventDefault();

onMounted(() => {
  window.addEventListener("keydown", onKey);
  // Mit eigener Szene kümmert sich der Player darum, sobald sie geladen ist
  if (!scene.value) preloadScene(props.nextScene ?? null);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <article class="card flashcard task-card" :class="{ typing: typing && !outcome }">
    <SceneClip
      v-if="scene"
      ref="clip"
      :scene="scene"
      :next="nextScene ?? null"
      :audio-only="audioOnly"
      autoplay
      :large="largePlayer"
      :concealed="!outcome"
      :has-other="false"
      :busy="false"
      keep-preloaded
      @failed="sceneFailed = true"
    >
      <template v-if="example && (outcome || task.kind === 'watchWord')" #subtitle><SentenceText :example="example" :gap="!outcome" /></template>
    </SceneClip>
    <div v-if="!outcome" class="flash-front">
      <p class="muted exam-question">
        {{ question }}
      </p>
      <FuriganaText v-if="task.kind === 'meaning'" class="flash-word" :text="task.card.text" :reading="showFurigana ? readingOf(task.card) : null" />
      <template v-if="example">
        <p v-if="task.kind === 'meaning'" class="flash-sentence"><SentenceText :example="example" /></p>
        <!-- Nur ohne Ton, sonst ist der Text erst mit der Antwort zu sehen -->
        <template v-else-if="sceneSentence">
          <p v-if="!audible" class="flash-sentence typed-sentence"><SentenceText :example="example" /></p>
        </template>
        <p v-else-if="!subtitled" class="flash-sentence typed-sentence"><SentenceText :example="example" gap /></p>
      </template>
      <TypedAnswer v-if="typing" ref="typedAnswer" :key="task.card.progressId" :card="task.card" :audible="audible" @checked="onTyped" @replay="clip?.play()" />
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
      <p class="flash-answer" :lang="nativeLanguage">{{ task.card.meanings.slice(0, 3).join(", ") }}</p>
      <template v-if="example">
        <p v-if="!subtitled" class="flash-sentence"><SentenceText :example="example" /></p>
        <p v-if="sceneSentence" class="flash-translation" :lang="nativeLanguage">{{ task.options[task.answer].text }}</p>
        <p class="muted source">{{ sourceText(example.source) }} · {{ positionLabel(example.unitType, example.startTime) }}</p>
      </template>
      <p v-if="(outcome.typed?.answer ?? task.card.text) !== task.card.baseForm" class="flash-base">
        <span class="muted">{{ t("Base form") }}</span>
        <FuriganaText class="flash-base-word" :text="task.card.baseForm" :reading="task.card.reading" />
      </p>
      <ReportWord :key="task.card.progressId" :progress-id="task.card.progressId" :word="task.card.text" :example="example" />
    </div>

    <ol v-if="task.options.length && !outcome" :class="['exam-options', { 'exam-sentences': sceneSentence }]">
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
        <!-- Vertippt, ein anderes passendes Wort oder nur am Rest des Satzes gescheitert -->
        <button v-if="(outcome.typed || (sceneSentence && outcome.given)) && !outcome.passed" type="button" :disabled="busy" @click="emit('done', true, outcome.given)">{{ t("Count as correct") }}</button>
        <button ref="nextButton" type="button" class="primary" :disabled="busy" @keydown.enter="ignoreRepeat" @click="emit('done', outcome.passed, outcome.given)">
          {{ nextLabel ?? t("Next") }} <kbd>{{ t("Enter") }}</kbd>
        </button>
      </template>
    </div>
  </article>
</template>
