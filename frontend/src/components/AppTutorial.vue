<script setup lang="ts">
import { computed, nextTick, ref } from "vue";

import { learningLanguage, nativeLanguage } from "../settings";
import { t, type MessageKey } from "../i18n";

/** Kurze Einführung: auswählen, kennenlernen, bewerten, dranbleiben. Die Bilder sind nachgebaut und nur zum Ansehen. */
defineProps<{ busy?: boolean; /** Beschriftung des letzten Knopfs */ doneLabel: string }>();
const emit = defineEmits<{ back: []; done: [] }>();

const pages: { title: MessageKey; texts: MessageKey[] }[] = [
  {
    title: "Pick what you want to understand",
    texts: [
      "Open the library and press “+ Study” on a series, movie or book. Its words then come up in your trainer.",
      "You can also pick just one episode or chapter, or single words in it.",
    ],
  },
  {
    title: "Meet new words where they are used",
    texts: [
      "Every word comes with a sentence it appears in, and with the scene if there is a video.",
      "Once you see the answer, you can click any word in the sentence to look it up.",
    ],
  },
  {
    title: "Say how well you knew it",
    texts: [
      "Words come back for review. Try to remember the meaning first, then show the answer and rate yourself.",
      "The easier it was, the longer the break until the word comes back.",
    ],
  },
  {
    title: "Come back every day",
    texts: [
      "Under “Review” you find everything that is due today. A due review comes even when you have no new words left for today.",
      "The bar on every title shows how far you are. When you have practised enough words, you are offered an exam.",
    ],
  },
];

const index = ref(0);
const page = computed(() => pages[index.value]);
const last = computed(() => index.value === pages.length - 1);
const heading = ref<HTMLElement | null>(null);

/** Beispiel in der Lernsprache */
const example = computed(() =>
  learningLanguage.value === "en"
    ? { before: "The ", word: "cat", after: " is sleeping.", reading: null, meaning: "Katze" }
    : { before: "", word: "猫", after: "が寝ている。", reading: "ねこ", meaning: nativeLanguage.value === "de" ? "Katze" : "cat" },
);

const ratings: { id: string; label: MessageKey; unit: "{n} min" | "{n} d"; n: number }[] = [
  { id: "again", label: "Again", unit: "{n} min", n: 1 },
  { id: "hard", label: "Hard", unit: "{n} d", n: 1 },
  { id: "good", label: "Good", unit: "{n} d", n: 4 },
  { id: "easy", label: "Easy", unit: "{n} d", n: 10 },
];

async function go(step: 1 | -1) {
  if (step < 0 && index.value === 0) return emit("back");
  if (step > 0 && last.value) return emit("done");
  index.value += step;
  // Screenreader lesen die neue Seite vor
  await nextTick();
  heading.value?.focus();
}
</script>

<template>
  <section class="card tutorial">
    <div class="tutorial-picture" aria-hidden="true">
      <div v-if="index === 0" class="tutorial-posters">
        <div v-for="(hue, i) in [18, 200, 265]" :key="hue" class="poster-placeholder" :style="{ '--hue': hue }">
          <span :class="['study-button', 'overlay', { on: i === 1 }]">{{ i === 1 ? t("✓ Studying") : t("+ Study") }}</span>
          {{ ["見", "猫", "本"][i] }}
        </div>
      </div>
      <div v-else-if="index === 1" class="tutorial-card">
        <span class="tutorial-scene">▶</span>
        <span class="tutorial-sentence" :lang="learningLanguage">{{ example.before }}<mark>{{ example.word }}</mark>{{ example.after }}</span>
        <span><strong :lang="learningLanguage">{{ example.word }}</strong><template v-if="example.reading"> ({{ example.reading }})</template> = {{ example.meaning }}</span>
      </div>
      <div v-else-if="index === 2" class="tutorial-ratings">
        <span v-for="rating in ratings" :key="rating.id" :class="['rate', `rate-${rating.id}`]">
          <span class="rate-interval">{{ t(rating.unit, { n: rating.n }) }}</span>
          {{ t(rating.label) }}
        </span>
      </div>
      <div v-else class="tutorial-progress">
        <div class="progress-bar">
          <div class="segment learned" style="width: 35%" />
          <div class="segment learning" style="width: 25%" />
          <div class="segment planned" style="width: 20%" />
        </div>
        <span><span class="swatch learned" />{{ t("Learned") }}</span>
        <span><span class="swatch learning" />{{ t("Currently learning") }}</span>
        <span><span class="swatch planned" />{{ t("In progress") }}</span>
      </div>
    </div>

    <h2 ref="heading" tabindex="-1">{{ t(page.title) }}</h2>
    <p v-for="text in page.texts" :key="text">{{ t(text) }}</p>

    <div class="tutorial-dots" role="img" :aria-label="t('Page {page} of {total}', { page: index + 1, total: pages.length })">
      <i v-for="(entry, i) in pages" :key="entry.title" :class="{ active: i === index }" />
    </div>
  </section>
  <div class="setup-actions">
    <button type="button" :disabled="busy" @click="go(-1)">{{ t("Back") }}</button>
    <button v-if="!last" type="button" class="link" :disabled="busy" @click="emit('done')">{{ t("Skip tutorial") }}</button>
    <button type="button" class="primary" :disabled="busy" @click="go(1)">{{ last ? doneLabel : t("Next") }}</button>
  </div>
</template>
