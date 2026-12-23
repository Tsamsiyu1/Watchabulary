<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type AdminWord, type Correction, type CorrectionPreview, type SourcedPlace, type WordPlace } from "../api/client";
import type { LearningLanguage } from "../languages";

/**
 * Teil des Formulars in der Wortliste: ein falsch erkanntes Wort um Buchstaben davor oder danach erweitern oder ganz
 * ändern. Zeigt alle Stellen, die das betrifft, und ob es das richtige Wort schon gibt.
 */
const props = defineProps<{ word: AdminWord; language: LearningLanguage; posLabels: Record<string, string> }>();
const emit = defineEmits<{
  /** Die Änderung, null solange das Wort dasselbe ist. `ready` ist false, solange die Vorschau dazu fehlt. */
  change: [correction: Correction | null, ready: boolean];
  /** Lesung und Bedeutungen des richtigen Worts, null = wieder die des bisherigen */
  suggest: [entry: { reading: string | null; meanings: string[] } | null];
  add: [meanings: string[]];
}>();

const from = ref<WordPlace | null>(props.word.reports.find((report) => report.example)?.example ?? props.word.example);
const before = ref(0);
const after = ref(0);
const baseForm = ref(props.word.baseForm);
const pos = ref(props.word.pos);
const posChosen = ref(false);
const skip = ref(new Set<number>());
/** Auch die Stellen ändern, die nicht mehr in die Liste passen */
const withHidden = ref(true);
const remember = ref(true);
const preview = ref<CorrectionPreview | null>(null);
const pending = ref(false);
const error = ref<string | null>(null);

const start = computed(() => (from.value ? from.value.positionStart - before.value : 0));
const end = computed(() => (from.value ? from.value.positionEnd + after.value : 0));
const surface = computed(() => from.value?.text.slice(start.value, end.value) ?? "");
const typed = computed(() => baseForm.value.trim());
const newWord = computed(() => before.value !== 0 || after.value !== 0 || typed.value !== props.word.baseForm);
const changed = computed(() => newWord.value || pos.value !== props.word.pos);
const target = computed(() => (changed.value ? preview.value?.existing.find((entry) => entry.pos === pos.value && entry.id !== props.word.id) : undefined));

/** Japanisch Buchstabe für Buchstabe, sonst ganze Wörter */
function step(text: string, backwards = false): number {
  if (props.language !== "ja") return (backwards ? /[^\s]+\s*$/ : /^\s*[^\s]+/).exec(text)?.[0].length ?? 0;
  const letters = [...text];
  return (backwards ? letters.at(-1) : letters[0])?.length ?? 0;
}
/** Neue Grenzen je Knopf, null wenn es dort nicht weitergeht */
const moves = computed(() => {
  const text = from.value?.text ?? "";
  const grow = { left: step(text.slice(0, start.value), true), right: step(text.slice(end.value)) };
  const shrink = { left: step(surface.value), right: step(surface.value, true) };
  const at = (left: number, right: number) => {
    const next = text.slice(start.value - left, end.value + right);
    const place = from.value;
    const overlaps = place && start.value - left < place.positionEnd && end.value + right > place.positionStart;
    return (left || right) && next && next.trim() === next && overlaps ? { left, right } : null;
  };
  return { growLeft: at(grow.left, 0), shrinkLeft: at(-shrink.left, 0), shrinkRight: at(0, -shrink.right), growRight: at(0, grow.right) };
});

function move(by: { left: number; right: number } | null) {
  if (!by) return;
  const follows = [surface.value, props.word.baseForm].includes(typed.value);
  before.value += by.left;
  after.value += by.right;
  if (follows) baseForm.value = before.value || after.value ? surface.value : props.word.baseForm;
}

/** Steht das getippte Wort so im Satz, gehört es genau dorthin. */
function type() {
  const place = from.value;
  if (!place || !typed.value) return;
  before.value = after.value = 0;
  if (typed.value === props.word.baseForm) return;
  for (let at = place.text.indexOf(typed.value); at !== -1; at = place.text.indexOf(typed.value, at + 1)) {
    const until = at + typed.value.length;
    if (at < place.positionEnd && until > place.positionStart) {
      before.value = place.positionStart - at;
      after.value = until - place.positionEnd;
      return;
    }
  }
}

function startFrom(place: WordPlace) {
  from.value = place;
  before.value = after.value = 0;
  baseForm.value = props.word.baseForm;
}

let latest = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
async function load() {
  const request = ++latest;
  try {
    const next = await api.previewCorrection(props.word.id, {
      occurrenceId: from.value?.occurrenceId,
      before: before.value,
      after: after.value,
      baseForm: typed.value,
    });
    if (request !== latest) return;
    preview.value = next;
    error.value = null;
    if (!posChosen.value) pos.value = (newWord.value && (next.existing[0]?.pos ?? next.suggestion.pos)) || props.word.pos;
  } catch (e) {
    if (request !== latest) return;
    preview.value = null;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (request === latest) pending.value = false;
  }
}
watch(
  [from, before, after, typed],
  (_, previous) => {
    // Auch eine schon laufende Anfrage zählt nicht mehr
    latest++;
    clearTimeout(timer);
    skip.value = new Set();
    withHidden.value = true;
    if (!typed.value || !from.value) {
      pending.value = false;
      return;
    }
    pending.value = true;
    timer = setTimeout(load, previous.length ? 250 : 0);
  },
  { immediate: true },
);

const hidden = computed(() => (preview.value ? preview.value.matching.total - preview.value.matching.places.length : 0));
const chosen = computed(() => {
  const { places = [] } = preview.value?.matching ?? {};
  return places.filter((place) => !skip.value.has(place.occurrenceId)).map((place) => place.occurrenceId);
});
const complete = computed(() => skip.value.size === 0 && (withHidden.value || !hidden.value));
const isChosen = (place: WordPlace) => !skip.value.has(place.occurrenceId);
function toggle(id: number) {
  const next = new Set(skip.value);
  if (!next.delete(id)) next.add(id);
  skip.value = next;
}
function chooseAll(all: boolean) {
  skip.value = new Set(all ? [] : preview.value?.matching.places.map((place) => place.occurrenceId).filter((id) => id !== from.value?.occurrenceId));
  withHidden.value = all;
}

watch(
  [changed, pending, preview, pos, skip, withHidden, remember],
  () => {
    if (!changed.value) return emit("change", null, true);
    const correction: Correction = {
      occurrenceId: from.value?.occurrenceId,
      before: before.value,
      after: after.value,
      baseForm: typed.value,
      pos: pos.value,
      skip: [...skip.value],
      ...(hidden.value && !withHidden.value ? { only: chosen.value } : {}),
      remember: remember.value && complete.value,
    };
    emit("change", correction, !pending.value && preview.value !== null && (chosen.value.length > 0 || (hidden.value > 0 && withHidden.value)));
  },
  { immediate: true },
);
watch([preview, target], () => {
  if (preview.value) emit("suggest", target.value ?? (newWord.value ? preview.value.suggestion : null));
});

/** Satz in drei Teilen, das Wort so wie es nach der Änderung wäre */
const parts = (place: WordPlace, left = 0, right = 0) => [
  place.text.slice(0, place.positionStart - left),
  place.text.slice(place.positionStart - left, place.positionEnd + right),
  place.text.slice(place.positionEnd + right),
];
const count = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "place" : "places"}`;
const groups = computed<{ id: "matching" | "other"; places: SourcedPlace[] }[]>(() =>
  preview.value ? (["matching", "other"] as const).map((id) => ({ id, places: preview.value![id].places })).filter((group) => group.places.length) : [],
);
</script>

<template>
  <div v-if="from" class="word-correction">
    <p class="correction-sentence" :lang="language">
      {{ parts(from, before, after)[0] }}<mark>{{ parts(from, before, after)[1] }}</mark>{{ parts(from, before, after)[2] }}
    </p>
    <div class="correction-span" role="group" :aria-label="language === 'ja' ? 'Letters of the word' : 'Extent of the word'">
      <button type="button" title="Add what comes before" aria-label="Add what comes before" :disabled="!moves.growLeft" @click="move(moves.growLeft)">+</button>
      <button type="button" title="Take away at the start" aria-label="Take away at the start" :disabled="!moves.shrinkLeft" @click="move(moves.shrinkLeft)">−</button>
      <strong :lang="language">{{ surface }}</strong>
      <button type="button" title="Take away at the end" aria-label="Take away at the end" :disabled="!moves.shrinkRight" @click="move(moves.shrinkRight)">−</button>
      <button type="button" title="Add what comes after" aria-label="Add what comes after" :disabled="!moves.growRight" @click="move(moves.growRight)">+</button>
    </div>
    <div class="correction-fields">
      <label>
        Word (base form)
        <input v-model="baseForm" :lang="language" maxlength="100" required @input="type" />
      </label>
      <label>
        Type
        <select v-model="pos" @change="posChosen = true">
          <option v-for="(label, id) in posLabels" :key="id" :value="id">{{ label }}</option>
        </select>
      </label>
    </div>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="target" class="correction-note" role="status">
      <strong :lang="language">{{ typed }}</strong> already exists ({{ posLabels[target.pos] ?? target.pos.toLowerCase() }}, {{ count(target.occurrenceCount) }}):
      {{ target.meanings.join(", ") || "no meaning yet" }}<br />
      The places below are added to it, and the meanings you save apply to all of them.
      <template v-if="target.removed">It was removed, saving brings it back.</template>
      <button v-if="word.meanings.length" type="button" class="text-link" @click="$emit('add', word.meanings)">
        Also keep the meanings of <span :lang="language">{{ word.baseForm }}</span>
      </button>
    </p>

    <div v-for="group in groups" :key="group.id" class="correction-places">
      <p v-if="group.id === 'matching'">
        <template v-if="changed">Change it here ({{ count(preview!.matching.total) }})</template>
        <template v-else>Where it occurs ({{ count(preview!.matching.total) }})</template>
        <template v-if="changed && preview!.matching.total > 1">
          <button type="button" class="text-link" @click="chooseAll(true)">All</button>
          <button type="button" class="text-link" @click="chooseAll(false)">Only the sentence above</button>
        </template>
      </p>
      <p v-else>Other letters around it, stays <span :lang="language">{{ word.baseForm }}</span> ({{ count(preview!.other.total) }})</p>
      <ul>
        <li v-for="place in group.places" :key="place.occurrenceId">
          <label v-if="group.id === 'matching' && changed" class="check">
            <input type="checkbox" :checked="isChosen(place)" @change="toggle(place.occurrenceId)" />
            <span>
              <span :lang="language">{{ parts(place, before, after)[0] }}<mark>{{ parts(place, before, after)[1] }}</mark>{{ parts(place, before, after)[2] }}</span>
              <small class="muted">{{ place.source }}</small>
            </span>
          </label>
          <template v-else>
            <span>
              <span :lang="language">{{ parts(place)[0] }}<mark>{{ parts(place)[1] }}</mark>{{ parts(place)[2] }}</span>
              <small class="muted">{{ place.source }}</small>
            </span>
            <button v-if="place.occurrenceId !== from.occurrenceId" type="button" @click="startFrom(place)">Start from this one</button>
          </template>
        </li>
        <li v-if="group.id === 'matching' && hidden">
          <label v-if="changed" class="check"><input v-model="withHidden" type="checkbox" /> <span>and {{ count(hidden) }} more</span></label>
          <span v-else class="muted">and {{ count(hidden) }} more</span>
        </li>
        <li v-if="group.id === 'other' && preview!.other.total > group.places.length" class="muted">and {{ count(preview!.other.total - group.places.length) }} more</li>
      </ul>
    </div>

    <label v-if="changed" class="check">
      <input v-model="remember" type="checkbox" :disabled="!complete" />
      <span>{{ complete ? "Also correct this in later imports" : "Later imports are not corrected, because you left out some places" }}</span>
    </label>
  </div>
</template>
