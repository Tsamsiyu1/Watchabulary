<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { api, type KanjiDetails } from "../api/client";
import { currentUser } from "../auth";
import { closeKanji, kanjiTrail, previousKanji } from "../kanji";
import { stageLabels } from "../stages";
import { nativeLanguage } from "../settings";
import FuriganaText from "./FuriganaText.vue";
import KanjiLinks from "./KanjiLinks.vue";
import ModalDialog from "./ModalDialog.vue";
import StrokeOrder from "./StrokeOrder.vue";
import TextWith from "./TextWith.vue";
import { t } from "../i18n";

/** Ein Kanji mit Bedeutungen, Lesungen, Strichfolge und den eigenen Wörtern damit. Liegt über der Seite, damit eine Lernkarte offen bleibt. */
const props = defineProps<{ character: string }>();

const details = ref<KanjiDetails | null>(null);
const error = ref<string | null>(null);
const top = ref<HTMLElement>();

/** So viele Wörter stehen gleich da, bei häufigen Kanji sind es sonst sehr viele */
const FIRST = 20;
const showAll = ref(false);

watch(
  () => props.character,
  async (character) => {
    details.value = null;
    error.value = null;
    showAll.value = false;
    top.value?.scrollIntoView({ block: "end" });
    try {
      const found = await api.kanji(character);
      if (props.character === character) details.value = found;
    } catch (e) {
      if (props.character === character) error.value = e instanceof Error ? e.message : String(e);
    }
  },
  { immediate: true },
);

const previous = computed(() => kanjiTrail.value.at(-2));
const words = computed(() => (showAll.value ? details.value?.words : details.value?.words.slice(0, FIRST)) ?? []);

/** た.べる: Was nach dem Punkt kommt, steht in Kana hinter dem Kanji */
const readings = (list: string[]) => list.map((reading) => ({ stem: reading.split(".")[0], ending: reading.split(".")[1] ?? "" }));

const facts = computed(() => {
  if (!details.value) return [];
  const { strokeCount, grade, frequency } = details.value;
  return [
    strokeCount && t("{n} stroke|{n} strokes", { n: strokeCount }),
    grade && (grade <= 6 ? t("Taught in grade {grade}", { grade }) : grade === 8 ? t("Taught in secondary school") : t("Used in names")),
    frequency && t("No. {frequency} in newspapers", { frequency }),
  ].filter(Boolean);
});
</script>

<template>
  <ModalDialog :title="t('Kanji {character}', { character })" @close="closeKanji">
    <div ref="top" class="kanji-top">
      <button v-if="previous" type="button" class="link" @click="previousKanji">← <span lang="ja">{{ previous }}</span></button>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!details" class="muted">{{ t("Loading …") }}</p>
    <template v-else>
      <div class="kanji-head">
        <StrokeOrder v-if="details.strokes" :key="character" :character="character" :strokes="details.strokes" />
        <p v-else class="kanji-large" lang="ja">{{ character }}</p>

        <div class="kanji-facts">
          <p v-if="details.meanings.length" class="kanji-meanings">{{ details.meanings.join(", ") }}</p>
          <p v-if="!details.installed" class="muted">
            {{ t("Readings and meanings are not loaded yet.") }}
            <RouterLink v-if="currentUser?.isAdmin" :to="{ name: 'settings', params: { section: 'dictionary' } }" class="text-link">{{ t("Update the Japanese dictionary") }}</RouterLink>
            <template v-else>{{ t("An admin can load them by updating the Japanese dictionary.") }}</template>
          </p>
          <dl v-if="details.on.length || details.kun.length || details.word">
            <template v-if="details.on.length">
              <dt :title="t('Reading from Chinese, mostly in compounds')">{{ t("On") }}</dt>
              <dd lang="ja">{{ details.on.join("、") }}</dd>
            </template>
            <template v-if="details.kun.length">
              <dt :title="t('Japanese reading, mostly when the kanji stands alone or with kana')">{{ t("Kun") }}</dt>
              <dd lang="ja">
                <template v-for="(reading, i) in readings(details.kun)" :key="i">{{ i ? "、" : "" }}{{ reading.stem }}<span class="muted">{{ reading.ending }}</span></template>
              </dd>
            </template>
            <template v-if="details.word">
              <dt :title="t('The kanji alone, as a word')">{{ t("As a word") }}</dt>
              <dd>
                <span v-if="details.word.reading" lang="ja">{{ details.word.reading }}</span>
                {{ details.word.meanings.slice(0, 5).join("; ") }}
              </dd>
            </template>
          </dl>
          <p class="muted">{{ facts.join(" · ") }}</p>
        </div>
      </div>

      <h3><TextWith text="Your words with {word} ({count})" :values="{ count: details.words.length }"><template #word><span lang="ja">{{ character }}</span></template></TextWith></h3>
      <p v-if="!details.words.length" class="muted">{{ t("No words with this kanji in your media or lists yet.") }}</p>
      <ul v-else class="kanji-words">
        <li v-for="word in words" :key="word.lemmaId">
          <FuriganaText class="word" :text="word.baseForm" :reading="word.reading" />
          <span class="kanji-word-meaning" :lang="nativeLanguage">{{ (word.baseMeanings.length ? word.baseMeanings : word.meanings).slice(0, 3).join("; ") }}</span>
          <KanjiLinks :text="word.baseForm" :except="character" />
          <span :class="['badge', `badge-${word.stage}`]">{{ t(stageLabels[word.stage]) }}</span>
        </li>
      </ul>
      <button v-if="details.words.length > words.length" type="button" @click="showAll = true">{{ t("Show all {count}", { count: details.words.length }) }}</button>

      <p class="muted hint kanji-sources">
        <TextWith text="Readings and meanings: {link} and JMdict by the {link2} ({link3}). Stroke order: {link4} by Ulrich Apel ({link5})."><template #link><a href="https://www.edrdg.org/wiki/index.php/KANJIDIC_Project" target="_blank" rel="noopener noreferrer">KANJIDIC2</a></template><template #link2><a href="https://www.edrdg.org/edrdg/licence.html" target="_blank" rel="noopener noreferrer">EDRDG</a></template><template #link3><a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></template><template #link4><a href="https://kanjivg.tagaini.net" target="_blank" rel="noopener noreferrer">KanjiVG</a></template><template #link5><a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a></template></TextWith>
      </p>
    </template>
  </ModalDialog>
</template>
