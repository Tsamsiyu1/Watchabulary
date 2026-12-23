<script setup lang="ts">
import { computed, ref, watch } from "vue";

import {
  api,
  isChapter,
  positionLabel,
  unitLabel,
  type ContextLine,
  type JlptVocabularyItem,
  type MediaUnit,
  type ProgressStatus,
  type ReviewExample,
  type VocabularyItem,
} from "../api/client";
import { learningLanguage } from "../settings";
import { currentUser } from "../auth";
import { playScene, sceneOf } from "../scene";
import { canPlay } from "../videos";
import JlptBadge from "./JlptBadge.vue";
import FuriganaText from "./FuriganaText.vue";
import KanjiLinks from "./KanjiLinks.vue";
import TextWith from "./TextWith.vue";
import { grammarText, sourceText, t, type MessageKey } from "../i18n";

/** Stellen des Wortes in einer Folge oder, ohne `unit`, in allen Medien */
const props = defineProps<{ unit: (MediaUnit & { mediaTitle: string }) | null; item: VocabularyItem | JlptVocabularyItem }>();
defineEmits<{ close: []; status: [ProgressStatus] }>();

type Place = Omit<ReviewExample, "furigana" | "mediaUnitId">;
const occurrences = ref<Place[]>([]);
const total = ref(0);
const context = ref<Record<number, ContextLine[]>>({});

watch(
  () => [props.item.kind, props.item.id],
  async () => {
    context.value = {};
    const { unit, item } = props;
    if ("lemmaId" in item) {
      const found = await api.wordPlaces(item.lemmaId);
      if (item.id !== props.item.id) return;
      occurrences.value = found.places;
      total.value = found.total;
    } else if (unit) {
      const found = await api.getOccurrences(unit.id, item.kind, item.id);
      if (item !== props.item) return;
      occurrences.value = found.map((place) => ({
        ...place,
        unitType: unit.type,
        source: `${unit.mediaTitle} · ${unitLabel(unit)}`,
        jellyfinItemId: unit.jellyfinItemId,
        jellyfinMediaSourceId: unit.jellyfinMediaSourceId,
      }));
      total.value = found.length;
    }
  },
  { immediate: true },
);

async function toggleContext(subtitleId: number) {
  if (context.value[subtitleId]) {
    const { [subtitleId]: _, ...rest } = context.value;
    context.value = rest;
    return;
  }
  context.value = { ...context.value, [subtitleId]: await api.getContext(subtitleId) };
}

const parts = (o: Place) => [
  o.text.slice(0, o.positionStart),
  o.text.slice(o.positionStart, o.positionEnd),
  o.text.slice(o.positionEnd),
];


/** Szene aus Jellyfin abspielen (nur wenn die Folge mit einem Video verknüpft ist und der Nutzer sie lernt). */
function play(o: Place) {
  const scene = sceneOf(o);
  if (scene) playScene(scene);
}

const actions: { status: ProgressStatus; label: MessageKey; title?: MessageKey }[] = [
  { status: "known", label: "Learned", title: "I know this word, don't review it" },
  { status: "learning", label: "Learn" },
  { status: "ignored", label: "Ignore" },
  { status: "new", label: "Reset" },
];

/** Im Trainer gelernt, wird also noch abgefragt. Von Hand markierte Wörter haben den Status "known". */
const learnedInTrainer = computed(() => props.item.stage === "learned" && props.item.status === "learning");
const activeStatus = computed<ProgressStatus>(() => (props.item.stage === "learned" ? "known" : props.item.status));
</script>

<template>
  <aside class="card panel">
    <button type="button" class="close" :aria-label="t('Close')" @click="$emit('close')">×</button>

    <h2 :lang="learningLanguage" class="panel-word">
      <FuriganaText :text="item.baseForm" :reading="item.reading" />
      <JlptBadge :level="item.jlpt" />
    </h2>
    <p v-if="item.kind === 'form' && item.text !== item.baseForm" class="panel-form" :lang="learningLanguage">
      <TextWith text="Form: {bold}"><template #bold><strong>{{ item.text }}</strong></template></TextWith>
    </p>
    <p v-if="item.grammar" class="grammar">{{ grammarText(item.grammar) }}</p>

    <ul v-if="item.meanings.length" class="meanings">
      <li v-for="meaning in item.meanings" :key="meaning">{{ meaning }}</li>
    </ul>
    <p v-if="item.baseMeanings.length" class="muted">
      <span :lang="learningLanguage">{{ item.baseForm }}</span>: {{ item.baseMeanings.slice(0, 5).join(", ") }}
    </p>
    <p v-if="!item.meanings.length" class="muted">{{ t("No meaning in the dictionary, so this word cannot be learned.") }}</p>

    <p v-if="item.kind === 'lemma' && item.forms.length > 1" class="muted" :lang="learningLanguage">
      {{ unit ? (isChapter(unit.type) ? t("Forms in this chapter:") : t("Forms in this episode:")) : t("Forms in your media:") }} {{ item.forms.join("、") }}
    </p>

    <KanjiLinks :text="item.baseForm" />

    <div class="actions">
      <button
        v-for="action in actions"
        :key="action.status"
        type="button"
        :class="{ active: activeStatus === action.status }"
        :title="action.title && t(action.title)"
        :disabled="action.status === 'learning' && !item.meanings.length"
        @click="$emit('status', action.status)"
      >
        {{ t(action.label) }}
      </button>
    </div>
    <p v-if="learnedInTrainer" class="muted">{{ t("Learned in the trainer, so it still comes up every few months. Click “Learned” to stop reviewing it.") }}</p>

    <slot />

    <RouterLink
      v-if="currentUser?.isAdmin"
      class="muted edit-word"
      :to="{ name: 'settings', params: { section: 'words' }, query: { search: item.baseForm } }"
    >
      {{ t("Edit or remove this word") }}
    </RouterLink>

    <h3>{{ t("Occurrences ({total})", { total }) }}</h3>
    <p v-if="total > occurrences.length" class="muted occurrence-source">{{ t("The first {n} are shown.", { n: occurrences.length }) }}</p>
    <ul class="occurrences">
      <li v-for="o in occurrences" :key="`${o.subtitleId}-${o.positionStart}`">
        <div class="occurrence-buttons">
          <button type="button" class="time" :title="t('Show context')" @click="toggleContext(o.subtitleId)">
            {{ positionLabel(o.unitType, o.startTime) }}
          </button>
          <button v-if="canPlay && o.jellyfinItemId && (!unit || unit.studying)" type="button" class="play" :title="t('Watch scene')" @click="play(o)">▶</button>
        </div>
        <div :lang="learningLanguage">
          <p v-if="!unit" class="muted occurrence-source">{{ sourceText(o.source) }}</p>
          <template v-if="context[o.subtitleId]">
            <p
              v-for="line in context[o.subtitleId]"
              :key="line.id"
              :class="{ 'context-line': line.id !== o.subtitleId }"
            >
              <template v-if="line.id === o.subtitleId">
                {{ parts(o)[0] }}<mark>{{ parts(o)[1] }}</mark>{{ parts(o)[2] }}
              </template>
              <template v-else>{{ line.text }}</template>
            </p>
          </template>
          <p v-else class="sentence">{{ parts(o)[0] }}<mark>{{ parts(o)[1] }}</mark>{{ parts(o)[2] }}</p>
        </div>
      </li>
    </ul>
  </aside>
</template>
