<script setup lang="ts">
import { computed, reactive, ref } from "vue";

import {
  api,
  type ImportResult,
  type JellyfinMediaSource,
  type RemoteSubtitle,
  type SubtitleSearchResult,
  type SubtitleSource,
} from "../api/client";
import { languageName, type LearningLanguage } from "../languages";
import TextWith from "./TextWith.vue";
import { t } from "../i18n";

/**
 * Untertitel für eine Folge oder einen Film suchen und importieren.
 * Gesucht wird erst nach Klick auf eine Quelle und nur dort.
 */
const props = defineProps<{
  itemId: string;
  /** Sprache der Untertitel */
  language: LearningLanguage;
  /** Schon importierte Episode, deren Untertitel ausgetauscht werden */
  mediaUnitId?: number;
  /** Wohin ein neuer Titel kommt */
  libraryId?: number;
}>();
const emit = defineEmits<{ imported: [ImportResult]; close: [] }>();

interface Search {
  loading: boolean;
  error: string | null;
  result: SubtitleSearchResult | null;
}

const allSources: { id: SubtitleSource; label: string }[] = [
  { id: "jellyfin", label: "Jellyfin" },
  { id: "opensubtitles", label: "OpenSubtitles" },
  { id: "jimaku", label: "Jimaku" },
];
/** Jimaku sammelt nur japanische Untertitel */
const sources = allSources.filter(({ id }) => id !== "jimaku" || props.language === "ja");
const selected = ref<SubtitleSource | null>(null);
/** Ergebnis je Quelle, damit ein Wechsel nicht neu sucht */
const searches = reactive<Partial<Record<SubtitleSource, Search>>>({});
const current = computed(() => (selected.value ? searches[selected.value] : undefined));
const currentLabel = computed(() => sources.find((s) => s.id === selected.value)?.label ?? "");

/** Spuren, die Jellyfin schon kennt. Ihre Sprachangabe kann fehlen oder falsch sein. */
const mediaSources = ref<JellyfinMediaSource[]>([]);
const tracks = computed(() =>
  mediaSources.value.flatMap((source) =>
    source.subtitles.map((track) => ({ ...track, key: `${source.id}-${track.index}`, mediaSourceId: source.id })),
  ),
);

const importing = ref<string | null>(null);
const importError = ref<string | null>(null);

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function searchIn(source: SubtitleSource) {
  selected.value = source;
  importError.value = null;
  const previous = searches[source];
  // Nach einem Fehler sucht ein weiterer Klick noch einmal
  if (previous && (previous.loading || previous.result?.configured)) return;

  searches[source] = { loading: true, error: null, result: null };
  const search = searches[source]!;
  try {
    if (source === "jellyfin") mediaSources.value = await api.jellyfinSources(props.itemId, props.language);
    search.result = await api.jellyfinSubtitleSearch(props.itemId, source, props.language);
  } catch (e) {
    search.error = messageOf(e);
  } finally {
    search.loading = false;
  }
}

const emptyMessage = computed(() => {
  const language = languageName(props.language);
  const plugins = current.value?.result?.providers;
  if (selected.value !== "jellyfin") return t("No {language} subtitles found on {source}.", { language, source: currentLabel.value });
  if (plugins?.length === 0) return t("Jellyfin has no active subtitle plugin.");
  return plugins
    ? t("No {language} subtitles found by Jellyfin's plugins ({plugins}).", { language, plugins: plugins.join(", ") })
    : t("No {language} subtitles found by Jellyfin's plugins.", { language });
});

function details(subtitle: RemoteSubtitle): string {
  return [
    subtitle.title,
    selected.value === "jellyfin" ? subtitle.provider : null,
    subtitle.downloads === null ? null : t("{n} download|{n} downloads", { n: subtitle.downloads }),
    subtitle.hearingImpaired ? t("hearing impaired") : null,
    subtitle.forced ? t("only partial") : null,
    subtitle.machineTranslated ? t("machine translated") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

async function use(key: string, choice: { remoteSubtitleId: string } | { mediaSourceId: string; subtitleIndex: number }) {
  importing.value = key;
  importError.value = null;
  try {
    emit("imported", await api.jellyfinImport({ itemId: props.itemId, mediaUnitId: props.mediaUnitId, libraryId: props.libraryId, language: props.language, ...choice }));
  } catch (e) {
    importError.value = messageOf(e);
  } finally {
    importing.value = null;
  }
}
</script>

<template>
  <div class="subtitle-search">
    <div class="subtitle-sources" role="group" :aria-label="t('Search subtitles on')">
      <button
        v-for="source in sources"
        :key="source.id"
        type="button"
        :class="{ active: selected === source.id }"
        :aria-pressed="selected === source.id"
        @click="searchIn(source.id)"
      >
        {{ source.label }}
      </button>
    </div>

    <p v-if="!selected" class="muted">{{ t("Choose where to search for {language} subtitles.", { language: languageName(language) }) }}</p>

    <template v-if="selected === 'jellyfin' && tracks.length > 0">
      <h4>{{ t("Already in Jellyfin") }}</h4>
      <ul>
        <li v-for="track in tracks" :key="track.key">
          <span>
            <strong>{{ track.title }}</strong>
            <span class="muted">{{ track.language ?? t("no language set") }}<template v-if="!track.textBased"> · {{ t("image subtitles, not readable") }}</template></span>
          </span>
          <button
            v-if="track.textBased"
            type="button"
            :disabled="importing !== null"
            @click="use(track.key, { mediaSourceId: track.mediaSourceId, subtitleIndex: track.index })"
          >
            {{ importing === track.key ? t("Importing …") : t("Use") }}
          </button>
        </li>
      </ul>
      <h4>{{ t("Found by plugins") }}</h4>
    </template>

    <template v-if="selected && current">
      <p v-if="current.loading" class="muted">{{ t("Searching {source} …", { source: currentLabel }) }}</p>
      <p v-else-if="current.result && !current.result.configured" class="muted">
        <TextWith text="{source} is not set up yet. Add an API key under {link}." :values="{ source: currentLabel }"><template #link><RouterLink :to="{ name: 'connections', params: { tab: 'subtitles' } }">{{ t("Connections") }}</RouterLink></template></TextWith>
      </p>
      <p v-else-if="current.result?.results.length === 0" class="muted">{{ emptyMessage }}</p>
      <ul v-else-if="current.result">
        <li v-for="subtitle in current.result.results" :key="subtitle.id">
          <span>
            <strong>{{ subtitle.name }}</strong>
            <span v-if="subtitle.hashMatch" class="badge">{{ t("Matches your file") }}</span>
            <span class="muted">{{ details(subtitle) }}</span>
          </span>
          <button type="button" :disabled="importing !== null" @click="use(subtitle.id, { remoteSubtitleId: subtitle.id })">
            {{ importing === subtitle.id ? t("Importing …") : t("Use") }}
          </button>
        </li>
      </ul>
      <p v-if="current.error" class="error" role="alert">{{ current.error }}</p>
    </template>

    <p v-if="importError" class="error" role="alert">{{ importError }}</p>
    <button type="button" class="link" @click="emit('close')">{{ t("Close search") }}</button>
  </div>
</template>
