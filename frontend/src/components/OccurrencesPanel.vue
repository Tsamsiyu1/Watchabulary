<script setup lang="ts">
import { ref, watch } from "vue";

import {
  api,
  formatTime,
  unitLabel,
  type ContextLine,
  type MediaUnit,
  type Occurrence,
  type ProgressStatus,
  type VocabularyItem,
} from "../api/client";
import { currentUser } from "../auth";
import { playScene } from "../scene";
import JlptBadge from "./JlptBadge.vue";
import FuriganaText from "./FuriganaText.vue";

const props = defineProps<{ unit: MediaUnit & { mediaTitle: string }; item: VocabularyItem }>();
defineEmits<{ close: []; status: [ProgressStatus] }>();

const occurrences = ref<Occurrence[]>([]);
const context = ref<Record<number, ContextLine[]>>({});

watch(
  () => [props.item.kind, props.item.id],
  async () => {
    context.value = {};
    occurrences.value = await api.getOccurrences(props.unit.id, props.item.kind, props.item.id);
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

const parts = (o: Occurrence) => [
  o.text.slice(0, o.positionStart),
  o.text.slice(o.positionStart, o.positionEnd),
  o.text.slice(o.positionEnd),
];

/** Szene aus Jellyfin abspielen (nur wenn die Episode mit einem Video verknüpft ist). */
function play(o: Occurrence) {
  if (!props.unit.jellyfinItemId) return;
  playScene({
    itemId: props.unit.jellyfinItemId,
    mediaSourceId: props.unit.jellyfinMediaSourceId,
    title: `${props.unit.mediaTitle} · ${unitLabel(props.unit)}`,
    subtitleId: o.subtitleId,
    startTime: o.startTime,
    endTime: o.endTime,
    text: o.text,
  });
}

const actions: { status: ProgressStatus; label: string }[] = [
  { status: "known", label: "Known" },
  { status: "learning", label: "Learn" },
  { status: "ignored", label: "Ignore" },
  { status: "new", label: "Reset" },
];
</script>

<template>
  <aside class="card panel">
    <button type="button" class="close" aria-label="Close" @click="$emit('close')">×</button>

    <h2 lang="ja" class="panel-word">
      <FuriganaText :text="item.baseForm" :reading="item.reading" />
      <JlptBadge :level="item.jlpt" />
    </h2>
    <p v-if="item.kind === 'form' && item.text !== item.baseForm" class="panel-form" lang="ja">
      Form: <strong>{{ item.text }}</strong>
    </p>
    <p v-if="item.grammar" class="grammar">{{ item.grammar }}</p>

    <ul v-if="item.meanings.length" class="meanings">
      <li v-for="meaning in item.meanings" :key="meaning">{{ meaning }}</li>
    </ul>
    <p v-if="item.baseMeanings.length" class="muted">
      <span lang="ja">{{ item.baseForm }}</span>: {{ item.baseMeanings.slice(0, 5).join(", ") }}
    </p>
    <p v-if="!item.meanings.length" class="muted">No meaning in the dictionary, so this word cannot be learned.</p>

    <p v-if="item.kind === 'lemma' && item.forms.length > 1" class="muted" lang="ja">
      Forms in this episode: {{ item.forms.join("、") }}
    </p>

    <div class="actions">
      <button
        v-for="action in actions"
        :key="action.status"
        type="button"
        :class="{ active: item.status === action.status }"
        :disabled="action.status === 'learning' && !item.meanings.length"
        @click="$emit('status', action.status)"
      >
        {{ action.label }}
      </button>
    </div>

    <RouterLink
      v-if="currentUser?.isAdmin"
      class="muted edit-word"
      :to="{ name: 'settings', params: { section: 'words' }, query: { search: item.baseForm } }"
    >
      Edit or remove this word
    </RouterLink>

    <h3>Occurrences ({{ occurrences.length }})</h3>
    <ul class="occurrences">
      <li v-for="o in occurrences" :key="`${o.subtitleId}-${o.positionStart}`">
        <div class="occurrence-buttons">
          <button type="button" class="time" title="Show context" @click="toggleContext(o.subtitleId)">
            {{ formatTime(o.startTime) }}
          </button>
          <button v-if="unit.jellyfinItemId" type="button" class="play" title="Watch scene" @click="play(o)">▶</button>
        </div>
        <div lang="ja">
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
