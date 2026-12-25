<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import { api, type AiWordStatus, type Media, type StudyTarget, type WordImportResult } from "../api/client";
import type { LearningLanguage } from "../languages";
import { fileNamePart, saveFile, today } from "../save-file";
import { refreshDueCounts } from "../settings";
import ExportScope from "./ExportScope.vue";
import WordImportPreview from "./WordImportPreview.vue";
import { formatDate, formatNumber, t } from "../i18n";

/** Neue Wörter aus Importen und ausgewählte vorhandene mit einer KI prüfen: Datei mit Anleitung herunterladen, der KI geben, Antwort einfügen. */
const props = defineProps<{ language: LearningLanguage; media: Omit<Media, "progress">[] }>();

const enabled = ref<boolean | null>(null);
const status = ref<AiWordStatus[]>([]);
const waiting = computed(() => status.value.find((entry) => entry.language === props.language) ?? null);
const busy = ref<"save" | "export" | "check" | "import" | "release" | "choose" | null>(null);
const error = ref<string | null>(null);
const answer = ref("");
const result = ref<WordImportResult | null>(null);

/** Nur Titel und Folgen, in denen Wörter warten */
const titles = computed(() => {
  const units = new Set(waiting.value?.units);
  return props.media
    .filter((entry) => entry.language === props.language)
    .map((entry) => ({ ...entry, units: entry.units.filter((unit) => units.has(unit.id)) }))
    .filter((entry) => entry.units.length);
});
const scope = ref<StudyTarget | null>(null);
const scopeName = ref<string | null>(null);
/** Wartende Wörter in der Auswahl, null = wird noch gezählt */
const inScope = ref<number | null>(null);
const words = computed(() => (scope.value ? (inScope.value ?? 0) : (waiting.value?.words ?? 0)));
async function count() {
  const counted = scope.value;
  inScope.value = null;
  if (!counted) return;
  const found = await api.aiWords(counted).catch(() => null);
  // Inzwischen kann etwas anderes gewählt sein
  if (found && scope.value === counted) inScope.value = found.find((entry) => entry.language === props.language)?.words ?? 0;
}
watch(scope, count);

/** Wörter je Datei, 0 = alle. Mehr schaffen viele Chats nicht in einer Antwort. */
const sizes = [50, 100, 200, 0];
const size = ref(100);
const parts = computed(() => {
  const step = size.value || words.value || 1;
  return Array.from({ length: Math.ceil(words.value / step) }, (_, i) => ({ offset: i * step, from: i * step + 1, to: Math.min(words.value, (i + 1) * step) }));
});

async function load() {
  status.value = await api.aiWords().catch(() => status.value);
  await count();
}
defineExpose({ load });

async function run(what: NonNullable<typeof busy.value>, action: () => Promise<void>) {
  busy.value = what;
  error.value = null;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = null;
  }
}

const save = (event: Event) => {
  const input = event.target as HTMLInputElement;
  return run("save", async () => {
    try {
      enabled.value = (await api.saveServerSettings({ aiWords: input.checked })).aiWords;
    } finally {
      input.checked = enabled.value ?? false;
    }
  });
};

const download = (part: { offset: number; from: number; to: number }) =>
  run("export", async () => {
    const file = await api.exportAiWords(props.language, scope.value, part.offset, size.value || undefined);
    saveFile(file, `watchabulary-ai-${props.language}${fileNamePart(scopeName.value)}-${today()}-${part.from}-${part.to}.txt`);
  });

const chooseFile = (event: Event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Leeren, damit dieselbe Datei noch einmal gewählt werden kann
  if (file) file.text().then((text) => ((answer.value = text), (input.value = "")));
};
watch(answer, (text) => {
  // Nach dem Übernehmen wird das Feld leer, das Ergebnis bleibt stehen
  if (text) result.value = null;
});
watch(() => props.language, () => (result.value = added.value = null));

const check = () =>
  run("check", async () => {
    result.value = await api.importAiWords(answer.value, false);
  });
const apply = () =>
  run("import", async () => {
    result.value = await api.importAiWords(answer.value, true);
    answer.value = "";
    await load();
    await refreshDueCounts().catch(() => {});
  });
function cancel() {
  answer.value = "";
  result.value = null;
}

/** Vorhandene Wörter dazunehmen: alle Titel der Sprache stehen zur Wahl */
const allTitles = computed(() => props.media.filter((entry) => entry.language === props.language));
const existing = ref<StudyTarget | null>(null);
const onlyMissing = ref(false);
const added = ref<{ added: number; checked: number; complete: number } | null>(null);
watch([existing, onlyMissing], () => (added.value = null));
const choose = () =>
  run("choose", async () => {
    added.value = await api.chooseAiWords(props.language, existing.value, onlyMissing.value);
    await load();
  });
const dropChosen = () =>
  run("release", async () => {
    await api.dropChosenAiWords(props.language);
    added.value = null;
    await load();
  });

const markChecked = () => {
  const text = t("Mark {n} word as checked? It then no longer waits for the AI and is left out next time.|Mark {n} words as checked? They then no longer wait for the AI and are left out next time.", { n: words.value });
  if (!window.confirm(text)) return;
  return run("release", async () => {
    await api.markAiWordsChecked(props.language, scope.value);
    await load();
  });
};

const release = () =>
  run("release", async () => {
    await api.releaseAiWords(props.language);
    await load();
  });

onMounted(() => {
  load();
  run("save", async () => {
    enabled.value = (await api.serverSettings()).aiWords;
  });
});
</script>

<template>
  <section class="card ai-words">
    <h2>{{ t("Check words with an AI") }}</h2>
    <label class="check">
      <input type="checkbox" :checked="enabled ?? false" :disabled="enabled === null || busy !== null" @change="save" />
      {{ t("Hold back new words after an import so that an AI can check them") }}
    </label>
    <p class="muted">
      {{ t("Applies to every import, also automatic ones. You download the new words with their sentences and finished instructions, give the file to an AI such as ChatGPT, Claude or Gemini, and paste its answer here. Until then the words have the meaning from the dictionary, and DeepL does not translate them.") }}
    </p>

    <details v-if="allTitles.length" class="existing-words">
      <summary>{{ t("Check words that are already there") }}</summary>
      <p class="muted">{{ t("Adds the words of a title to the file for the AI. They stay as they are until you apply an answer. Words an AI has already checked are left out.") }}</p>
      <div class="stack">
        <ExportScope v-model="existing" :media="allTitles" :disabled="busy !== null" />
        <label class="check"><input v-model="onlyMissing" type="checkbox" :disabled="busy !== null" /> <span>{{ t("Only add missing meanings") }}</span></label>
        <p class="muted hint">{{ onlyMissing ? t("Words that already have a meaning in your language stay as they are.") : t("The AI may also replace existing meanings, including those you corrected yourself.") }}</p>
        <button type="button" :disabled="busy !== null" @click="choose">{{ busy === "choose" ? t("Adding …") : t("Add words") }}</button>
      </div>
      <p v-if="added" class="success" role="status">
        {{ t("Added {n} word.|Added {n} words.", { n: added.added }) }}
        <template v-if="added.checked">{{ t("An AI has already checked {n} word.|An AI has already checked {n} words.", { n: added.checked }) }}</template>
        <template v-if="added.complete">{{ " " }}{{ t("{n} word already has a meaning.|{n} words already have a meaning.", { n: added.complete }) }}</template>
      </p>
    </details>

    <template v-if="waiting">
      <h3>{{ t("{n} word is waiting for the AI|{n} words are waiting for the AI", { n: waiting.words }) }}</h3>
      <p v-if="waiting.chosen" class="muted">
        {{ t("{n} of them was already there.|{n} of them were already there.", { n: waiting.chosen }) }}
        <button type="button" class="link" :disabled="busy !== null" @click="dropChosen">{{ t("Do not check them") }}</button>
      </p>
      <div class="stack">
        <ExportScope v-model="scope" :media="titles" :disabled="busy !== null" @named="scopeName = $event" />
        <p v-if="scope && inScope !== null" class="muted hint">{{ t("{n} of them is in this selection.|{n} of them are in this selection.", { n: inScope }) }}</p>
        <label>
          {{ t("Words per file") }}
          <select v-model.number="size">
            <option v-for="n in sizes" :key="n" :value="n">{{ n ? formatNumber(n) : t("All in one file") }}</option>
          </select>
        </label>
        <p class="muted hint">{{ t("In a chat, about 100 words per file make sense, because the answer has to fit in one message. Take all of them only for an AI that can edit files.") }}</p>
      </div>
      <div class="user-actions">
        <button v-for="part in parts" :key="part.offset" type="button" :disabled="busy !== null" @click="download(part)">
          {{ parts.length === 1 ? t("Download words") : t("Download words {from}–{to}", { from: part.from, to: part.to }) }}
        </button>
      </div>

      <p v-if="words" class="muted">
        {{ t("Already checked elsewhere, for example with a file with corrections?") }}
        <button type="button" class="link" :disabled="busy !== null" @click="markChecked">{{ t("Mark {n} word as checked|Mark {n} words as checked", { n: words }) }}</button>
      </p>

      <form class="stack" @submit.prevent="check">
        <label>
          {{ t("Answer from the AI") }}
          <textarea v-model="answer" rows="5" spellcheck="false" :disabled="busy !== null" :placeholder="t('Paste the answer here')"></textarea>
        </label>
        <label>
          {{ t("or choose it as a file") }}
          <input type="file" accept=".txt,.json,.jsonl,.md,text/plain" :disabled="busy !== null" @change="chooseFile" />
        </label>
        <button v-if="!result || result.applied" type="submit" :disabled="busy !== null || !answer.trim()">{{ busy === "check" ? t("Checking …") : t("Show changes") }}</button>
      </form>
    </template>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <WordImportPreview v-if="result" :result="result" :busy="busy !== null" :importing="busy === 'import'" @apply="apply" @cancel="cancel" />

    <p v-if="waiting?.until" class="muted">
      {{ t("Without an answer, the new words are processed without an AI from {date}.", { date: formatDate(waiting.until, { dateStyle: "medium" }) }) }}
      <button type="button" class="link" :disabled="busy !== null" @click="release">{{ t("Process them without an AI now") }}</button>
    </p>
  </section>
</template>
