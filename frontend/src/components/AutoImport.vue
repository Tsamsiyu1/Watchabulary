<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

import { languageName } from "../languages";
import { api, type AutoImportMode, type AutoImportStatus } from "../api/client";
import { formatDate, serverText, t, type MessageKey } from "../i18n";

/** Neue Folgen aus Jellyfin von selbst importieren: Schalter für den Admin und was noch auf Untertitel wartet. */
const emit = defineEmits<{ changed: [] }>();

const status = ref<AutoImportStatus | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let closed = false;

const options: { mode: AutoImportMode; label: MessageKey }[] = [
  { mode: "tracks", label: "On, subtitles from Jellyfin only" },
  { mode: "online", label: "On, also search online" },
  { mode: "off", label: "Off" },
];

const time = (value: string) => formatDate(value, { dateStyle: "medium", timeStyle: "short" });
const checkedAt = computed(() => (status.value?.checkedAt ? time(status.value.checkedAt) : null));
const episodeLabel = (season: number | null, number: number) => (season === null ? t("Episode {number}", { number }) : `S${season}E${String(number).padStart(2, "0")}`);

/** Lädt den Stand, solange gesucht wird immer wieder */
async function load() {
  clearTimeout(timer);
  const wasRunning = status.value?.running;
  status.value = await api.autoImport();
  if (closed) return;
  if (status.value.running) timer = setTimeout(() => load().catch(show), 2000);
  else if (wasRunning) emit("changed");
}

const show = (e: unknown) => {
  error.value = e instanceof Error ? e.message : String(e);
};

async function run(action: () => Promise<unknown>) {
  busy.value = true;
  error.value = null;
  try {
    await action();
  } catch (e) {
    show(e);
  } finally {
    busy.value = false;
  }
}

const save = (event: Event) => {
  const select = event.target as HTMLSelectElement;
  return run(async () => {
    try {
      await api.saveServerSettings({ autoImport: select.value as AutoImportMode });
    } catch (e) {
      if (status.value) select.value = status.value.mode;
      throw e;
    }
    await load();
  });
};

/** null = alle. Danach gleich suchen: Als neu zählt, was nach der ersten Suche dazukommt. */
const saveSeries = (series: number[] | null) =>
  run(async () => {
    try {
      await api.saveServerSettings({ autoImportSeries: series });
      await api.checkAutoImport();
    } finally {
      await load();
    }
  });

const toggleAll = (event: Event) => saveSeries((event.target as HTMLInputElement).checked ? null : []);

function toggleSeries(id: number, event: Event) {
  const enabled = (status.value?.series ?? []).filter((entry) => entry.enabled && entry.id !== id).map((entry) => entry.id);
  return saveSeries((event.target as HTMLInputElement).checked ? [...enabled, id] : enabled);
}

const severalLanguages = computed(() => new Set(status.value?.series.map((entry) => entry.language)).size > 1);

const check = () =>
  run(async () => {
    status.value = await api.checkAutoImport();
    await load();
  });

onMounted(() => run(load));
onBeforeUnmount(() => {
  closed = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="card auto-import">
    <h2>{{ t("New episodes") }}</h2>
    <p class="muted">
      {{ t("When Jellyfin gets a new episode of a series that is already in Watchabulary, it is imported by itself. Episodes that were there before stay as they are, import those above.") }}
    </p>
    <template v-if="status">
      <div class="stack">
        <label>
          {{ t("Import new episodes automatically") }}
          <select :value="status.mode" :disabled="busy" @change="save">
            <option v-for="{ mode, label } in options" :key="mode" :value="mode">{{ t(label) }}</option>
          </select>
        </label>
        <p v-if="status.mode === 'online'" class="muted hint">
          {{ t("Uses the subtitle plugins of Jellyfin, OpenSubtitles and Jimaku. Nobody checks the match, so the timing can be off. Replace wrong ones under “Subtitles & books”.") }}
        </p>
        <fieldset v-if="status.mode !== 'off'" class="auto-import-series" :disabled="busy">
          <legend>{{ t("Series") }}</legend>
          <label class="check">
            <input type="checkbox" :checked="status.allSeries" @change="toggleAll" />
            {{ t("All series, also ones added later") }}
          </label>
          <ul>
            <li v-for="entry in status.series" :key="entry.id">
              <label class="check">
                <input type="checkbox" :checked="entry.enabled" @change="toggleSeries(entry.id, $event)" />
                {{ entry.title }}<template v-if="severalLanguages"> ({{ languageName(entry.language) }})</template>
              </label>
            </li>
          </ul>
          <p v-if="!status.series.length" class="muted hint">{{ t("No series from Jellyfin yet.") }}</p>
        </fieldset>
        <button v-if="status.mode !== 'off'" type="button" :disabled="busy || status.running" @click="check">
          {{ status.running ? t("Checking …") : t("Check now") }}
        </button>
      </div>
      <p v-if="status.mode !== 'off'" class="muted hint">
        {{ t("Checks every 15 minutes.") }}<template v-if="checkedAt"> {{ t("Last check: {checkedAt}.", { checkedAt }) }}</template>
      </p>
      <p v-if="status.error" class="error">{{ serverText(status.error) }}</p>
      <p v-if="status.wordsHeldBack" class="muted hint">
        {{ t("Less than 10% of the DeepL quota is left, or DeepL does not answer. New words that are not in the dictionary are translated later.") }}
      </p>
      <template v-if="status.waiting.length">
        <h3>{{ t("Waiting for subtitles") }}</h3>
        <ul class="jf-episodes">
          <li v-for="entry in status.waiting" :key="`${entry.mediaId}:${entry.season}:${entry.number}`">
            <span class="jf-episode-label">{{ episodeLabel(entry.season, entry.number) }}</span>
            <span class="jf-episode-name">{{ entry.title }}: {{ entry.name }}</span>
            <span class="jf-episode-error jf-episode-waiting">{{ t("{reason}. Next try: {time}", { reason: serverText(entry.reason), time: time(entry.nextTry) }) }}</span>
          </li>
        </ul>
      </template>
    </template>
    <p v-else-if="!error" class="muted">{{ t("Loading …") }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
</template>
