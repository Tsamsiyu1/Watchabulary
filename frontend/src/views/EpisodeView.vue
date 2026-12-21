<script setup lang="ts">
import { computed, ref, watch } from "vue";

import {
  api,
  formatTime,
  unitLabel,
  type MediaUnit,
  type ProgressStatus,
  type ReviewCounts,
  type VocabularyItem,
} from "../api/client";
import JlptBadge from "../components/JlptBadge.vue";
import FuriganaText from "../components/FuriganaText.vue";
import OccurrencesPanel from "../components/OccurrencesPanel.vue";
import ProgressBar from "../components/ProgressBar.vue";
import { playScene } from "../scene";
import { learningMode, refreshDueCounts } from "../settings";

const props = defineProps<{ id: number }>();

const unit = ref<(MediaUnit & { mediaTitle: string }) | null>(null);
const items = ref<VocabularyItem[]>([]);
const loading = ref(true);
const selected = ref<VocabularyItem | null>(null);
const query = ref("");
const statusFilter = ref<"open" | "all" | ProgressStatus>("open");

const statusLabels: Record<ProgressStatus, string> = {
  new: "neu",
  learning: "lerne ich",
  known: "kenne ich",
  ignored: "ignoriert",
};

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return items.value.filter((item) => {
    if (statusFilter.value === "open" && (item.status === "known" || item.status === "ignored")) return false;
    if (statusFilter.value !== "open" && statusFilter.value !== "all" && item.status !== statusFilter.value) {
      return false;
    }
    if (!q) return true;
    return (
      item.text.includes(q) ||
      item.baseForm.includes(q) ||
      (item.reading ?? "").includes(q) ||
      item.meanings.some((m) => m.toLowerCase().includes(q))
    );
  });
});

const reviewCounts = ref<ReviewCounts | null>(null);
const deckMessage = ref<string | null>(null);
const reviewDue = computed(() =>
  reviewCounts.value ? reviewCounts.value.new + reviewCounts.value.learning + reviewCounts.value.review : 0,
);
const openCount = computed(() => items.value.filter((i) => i.status === "new").length);

async function loadReviewCounts() {
  reviewCounts.value = await api.reviewCounts(props.id);
}

async function load() {
  loading.value = true;
  selected.value = null;
  deckMessage.value = null;
  const [unitData, vocabulary] = await Promise.all([
    api.getMediaUnit(props.id),
    api.getVocabulary(props.id, learningMode.value),
    loadReviewCounts(),
  ]);
  unit.value = unitData;
  items.value = vocabulary.items;
  loading.value = false;
}

async function setStatus(item: VocabularyItem, status: ProgressStatus) {
  await api.setProgress(item.kind, item.id, status);
  item.status = status;
  await Promise.all([loadReviewCounts(), refreshDueCounts(), refreshUnit()]);
}

async function refreshUnit() {
  unit.value = await api.getMediaUnit(props.id);
}

/** Alle neuen Vokabeln der Episode in den Trainer aufnehmen. */
async function addAllToDeck() {
  const { added } = await api.addEpisodeToDeck(props.id);
  for (const item of items.value) if (item.status === "new") item.status = "learning";
  deckMessage.value = `${added} ${added === 1 ? "Vokabel" : "Vokabeln"} im Trainer.`;
  await Promise.all([loadReviewCounts(), refreshDueCounts(), refreshUnit()]);
}

watch(() => [props.id, learningMode.value], load, { immediate: true });
</script>

<template>
  <div v-if="unit" class="episode">
    <div class="episode-head">
      <div>
        <RouterLink
          :to="unit.number !== null ? { name: 'series', params: { id: unit.mediaId } } : '/'"
          class="muted back"
        >
          ← {{ unit.number !== null ? unit.mediaTitle : "Bibliothek" }}
        </RouterLink>
        <h1>{{ unit.mediaTitle }}</h1>
        <p class="muted">{{ unitLabel(unit) }} · {{ unit.subtitleCount }} Untertitelzeilen</p>
        <button
          v-if="unit.jellyfinItemId"
          type="button"
          class="watch-button"
          @click="playScene({ itemId: unit.jellyfinItemId, mediaSourceId: unit.jellyfinMediaSourceId, title: `${unit.mediaTitle} · ${unitLabel(unit)}` })"
        >
          ▶ Folge ansehen
        </button>
      </div>
      <div class="stat">
        <template v-if="unit.progress">
          <strong>{{ unit.progress.percent }} %</strong>
          <span class="muted">{{ unit.progress.learned }} von {{ unit.progress.total - unit.progress.ignored }} gelernt</span>
          <ProgressBar :progress="unit.progress" />
        </template>
      </div>
    </div>

    <div class="deck-bar card">
      <div>
        <strong>Vokabeltrainer</strong>
        <span v-if="reviewCounts" class="muted">
          {{ reviewCounts.new }} neu · {{ reviewCounts.learning + reviewCounts.review }} fällig
        </span>
        <span v-if="deckMessage" class="success-text">{{ deckMessage }}</span>
      </div>
      <div class="deck-actions">
        <button v-if="openCount" type="button" @click="addAllToDeck">Alle {{ openCount }} neuen in den Trainer</button>
        <RouterLink :to="{ name: 'review', query: { episode: id } }" class="button primary" :class="{ disabled: !reviewDue }">
          Diese Episode lernen
        </RouterLink>
      </div>
    </div>

    <div class="toolbar">
      <input v-model="query" type="search" placeholder="Suchen (Wort, Lesung, Bedeutung)" />
      <select v-model="statusFilter">
        <option value="open">Offen (ohne bekannt/ignoriert)</option>
        <option value="all">Alle</option>
        <option value="new">Neu</option>
        <option value="learning">Lerne ich</option>
        <option value="known">Kenne ich</option>
        <option value="ignored">Ignoriert</option>
      </select>
      <span class="muted">{{ filtered.length }} {{ learningMode === "form" ? "Formen" : "Wörter" }}</span>
    </div>

    <div class="episode-body" :class="{ 'with-panel': selected }">
      <p v-if="loading" class="muted">Lädt …</p>
      <ol v-else class="vocab-list">
        <li
          v-for="item in filtered"
          :key="`${item.kind}-${item.id}`"
          :class="['vocab-item', `status-${item.status}`, { selected: selected?.id === item.id }]"
          @click="selected = item"
        >
          <div class="vocab-word">
            <FuriganaText class="word" :text="item.text" :reading="item.kind === 'lemma' ? item.reading : null" />
            <span v-if="item.kind === 'form' && item.text !== item.baseForm" class="base muted" lang="ja">
              → {{ item.baseForm }}<template v-if="item.reading">（{{ item.reading }}）</template>
            </span>
            <span v-else-if="item.kind === 'form' && item.reading" class="base muted" lang="ja">（{{ item.reading }}）</span>
          </div>
          <div class="vocab-meaning">
            <span v-if="item.meanings.length">{{ item.meanings.slice(0, 3).join("; ") }}</span>
            <span v-else class="muted">keine Bedeutung im Wörterbuch</span>
            <span v-if="item.grammar" class="grammar">{{ item.grammar }}</span>
          </div>
          <div class="vocab-meta muted">
            <JlptBadge :level="item.jlpt" />
            <span title="Vorkommen">{{ item.occurrenceCount }}×</span>
            <span title="Erstes Vorkommen">{{ formatTime(item.firstStartTime) }}</span>
            <span :class="['badge', `badge-${item.status}`]">{{ statusLabels[item.status] }}</span>
          </div>
        </li>
      </ol>

      <OccurrencesPanel
        v-if="selected"
        :unit="unit"
        :item="selected"
        @close="selected = null"
        @status="(status) => selected && setStatus(selected, status)"
      />
    </div>
  </div>
</template>
