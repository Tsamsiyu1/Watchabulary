<script setup lang="ts" generic="Item extends VocabularyItem | JlptVocabularyItem">
import { computed, ref, watch, type Ref } from "vue";

import { countLabel, api, positionLabel, type JlptVocabularyItem, type ListVocabularyItem, type MediaUnit, type ProgressStatus, type Stage, type VocabularyItem } from "../api/client";
import { playScene, sceneOf } from "../scene";
import { canPlay } from "../videos";
import { learningLanguage, learningMode } from "../settings";
import { stageLabels } from "../stages";
import AddToList from "./AddToList.vue";
import FuriganaText from "./FuriganaText.vue";
import JlptBadge from "./JlptBadge.vue";
import OccurrencesPanel from "./OccurrencesPanel.vue";
import TextWith from "./TextWith.vue";
import { grammarText, t } from "../i18n";

/**
 * Durchsuchbare Wortliste mit Seitenleiste: die Wörter einer Folge (mit `unit`), einer JLPT-Stufe oder einer eigenen
 * Vokabelliste. Der Slot `word` steht in der Seitenleiste, ohne ihn lassen sich die Wörter in eine Liste aufnehmen.
 */
const props = withDefaults(
  defineProps<{ items: Item[]; loading: boolean; unit?: (MediaUnit & { mediaTitle: string }) | null; filter?: "open" | "all" }>(),
  { unit: null, filter: "open" },
);
const emit = defineEmits<{ changed: [] }>();
defineSlots<{ word?(props: { item: Item }): unknown }>();

const selected = ref(null) as Ref<Item | null>;
const query = ref("");
const stageFilter = ref<"open" | "all" | Stage>(props.filter);
const error = ref<string | null>(null);

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.items.filter((item) => {
    if (stageFilter.value === "open" && ["learned", "ignored"].includes(item.stage)) return false;
    if (stageFilter.value !== "open" && stageFilter.value !== "all" && item.stage !== stageFilter.value) return false;
    if (!q) return true;
    return (
      item.text.includes(q) ||
      item.baseForm.includes(q) ||
      (item.reading ?? "").includes(q) ||
      [...item.meanings, ...item.baseMeanings].some((m) => m.toLowerCase().includes(q))
    );
  });
});

// Andere Folge, Stufe oder anderer Lernmodus
watch(
  () => props.items,
  (items) => {
    const open = selected.value;
    // Eine eigene Liste lädt nach jeder Änderung neu, das Wort bleibt dann offen
    selected.value = (!props.unit && open && items.find((item) => item.kind === open.kind && item.id === open.id)) || null;
  },
);

async function run(action: () => Promise<void>) {
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

const setStatus = (item: Item, status: ProgressStatus) =>
  run(async () => {
    item.stage = (await api.setProgress(item.kind, item.id, status)).stage;
    item.status = status;
    emit("changed");
  });

/** Nur bei JLPT-Listen: Dort gehört das Wort zu keiner Folge, die Szene kommt aus irgendeiner. */
const jlptItem = (item: VocabularyItem | JlptVocabularyItem) => ("lemmaId" in item ? item : null);
/** Nur in eigenen Listen */
const noteOf = (item: VocabularyItem | JlptVocabularyItem | ListVocabularyItem) => ("note" in item ? item.note : "");
/** Zuletzt gezeigte Stelle je Wort, damit beim nächsten Klick eine andere kommt */
const shownScene = new Map<number, number>();
const showScene = (lemmaId: number) =>
  run(async () => {
    const example = await api.randomScene(lemmaId, shownScene.get(lemmaId));
    shownScene.set(lemmaId, example.subtitleId);
    const scene = sceneOf(example);
    if (scene) playScene(scene);
  });
</script>

<template>
  <div class="toolbar">
    <input v-model="query" type="search" :placeholder="learningLanguage === 'ja' ? t('Search (word, reading, meaning)') : t('Search (word, meaning)')" :aria-label="t('Search')" />
    <select v-model="stageFilter" :aria-label="t('Filter')">
      <option value="open">{{ t("Not learned yet") }}</option>
      <option value="all">{{ t("All") }}</option>
      <option value="new">{{ t("New") }}</option>
      <option value="planned">{{ t("In progress") }}</option>
      <option value="learning">{{ t("Currently learning") }}</option>
      <option value="learned">{{ t("Learned") }}</option>
      <option value="ignored">{{ t("Ignored") }}</option>
    </select>
    <span class="muted">{{ countLabel(filtered.length, learningMode === "form" && unit ? "form" : "word") }}</span>
    <AddToList v-if="!$slots.word && filtered.length" :kind="filtered[0].kind" :ids="filtered.map((item) => item.id)" :unit-id="unit?.id" :label="t('+ Add all to list')" />
  </div>
  <p v-if="error" class="error" role="alert">{{ error }}</p>

  <div class="episode-body" :class="{ 'with-panel': selected }">
    <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
    <p v-else-if="!filtered.length" class="muted">{{ t("No words here.") }}</p>
    <ol v-else :class="['vocab-list', { 'with-scenes': !unit }]">
      <li
        v-for="item in filtered"
        :key="`${item.kind}-${item.id}`"
        :class="['vocab-item', `stage-${item.stage}`, { selected: selected?.id === item.id }]"
        @click="selected = item"
      >
        <!-- JLPT-Listen kennen nur Grundformen, die gelernte Form steht darunter -->
        <div v-if="!unit" class="vocab-word">
          <FuriganaText class="word" :text="item.baseForm" :reading="item.reading" />
          <span v-if="item.text !== item.baseForm" class="base muted"><TextWith text="Form: {word}"><template #word><span :lang="learningLanguage">{{ item.text }}</span></template></TextWith></span>
        </div>
        <div v-else class="vocab-word">
          <FuriganaText class="word" :text="item.text" :reading="item.kind === 'lemma' ? item.reading : null" />
          <span v-if="item.kind === 'form' && item.text !== item.baseForm" class="base muted" :lang="learningLanguage">
            → {{ item.baseForm }}<template v-if="item.reading">（{{ item.reading }}）</template>
          </span>
          <span v-else-if="item.kind === 'form' && item.reading" class="base muted" :lang="learningLanguage">（{{ item.reading }}）</span>
        </div>
        <div class="vocab-meaning">
          <span v-if="item.meanings.length">{{ (!unit && item.baseMeanings.length ? item.baseMeanings : item.meanings).slice(0, 3).join("; ") }}</span>
          <span v-else class="muted">{{ t("no meaning in the dictionary") }}</span>
          <span v-if="unit && item.grammar" class="grammar">{{ grammarText(item.grammar) }}</span>
          <span v-if="noteOf(item)" class="muted list-note">{{ noteOf(item) }}</span>
        </div>
        <div class="vocab-meta muted">
          <JlptBadge v-if="unit || $slots.word" :level="item.jlpt" />
          <button
            v-if="canPlay && jlptItem(item)?.hasScene"
            type="button"
            class="button small"
            :title="t('Play a scene with this word, a different one each time')"
            @click.stop="showScene(jlptItem(item)!.lemmaId)"
          >
            ▶ {{ t("Scene") }}
          </button>
          <span :title="t('Occurrences')">{{ item.occurrenceCount }}×</span>
          <span v-if="unit && 'firstStartTime' in item" :title="t('First occurrence')">{{ positionLabel(unit.type, item.firstStartTime) }}</span>
          <span v-if="!item.meanings.length && ['new', 'learning'].includes(item.status)" class="badge">{{ t("not learnable") }}</span>
          <span v-else :class="['badge', `badge-${item.stage}`]">{{ t(stageLabels[item.stage]) }}</span>
        </div>
      </li>
    </ol>

    <OccurrencesPanel
      v-if="selected"
      :unit="unit"
      :item="selected"
      @close="selected = null"
      @status="(status) => selected && setStatus(selected, status)"
    >
      <slot name="word" :item="selected">
        <AddToList :key="selected.id" :kind="selected.kind" :ids="[selected.id]" :unit-id="unit?.id" :label="t('+ Add to list')" />
      </slot>
    </OccurrencesPanel>
  </div>
</template>
