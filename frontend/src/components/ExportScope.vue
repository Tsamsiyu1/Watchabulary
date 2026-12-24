<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { isBook, isChapter, seasonLabel, unitLabel, type Media, type MediaUnit, type StudyTarget } from "../api/client";
import { languageName } from "../languages";
import { kindLabels, kindOf, mediaKinds } from "../library";
import { t } from "../i18n";

/** Wovon exportiert wird: alles, ein Titel, eine Staffel oder eine Folge. */
type Entry = Omit<Media, "progress">;
const props = defineProps<{ media: Entry[]; disabled?: boolean }>();
/** null = alles */
const scope = defineModel<StudyTarget | null>({ required: true });
/** Name der Auswahl für den Dateinamen */
const emit = defineEmits<{ named: [name: string | null] }>();

const mediaId = ref(0);
/** "" = ganzer Titel, "s1" = Staffel, "s" = Folgen ohne Staffel, "u5" = Folge */
const part = ref("");

const mixed = computed(() => new Set(props.media.map((entry) => entry.language)).size > 1);
const groups = computed(() =>
  mediaKinds.map((kind) => ({ kind, entries: props.media.filter((entry) => kindOf(entry) === kind) })).filter((group) => group.entries.length),
);

const chosen = computed(() => props.media.find((entry) => entry.id === mediaId.value) ?? null);
const seasons = computed(() => {
  const bySeason = new Map<number | null, MediaUnit[]>();
  for (const unit of chosen.value?.units ?? []) bySeason.set(unit.season, [...(bySeason.get(unit.season) ?? []), unit]);
  return [...bySeason].map(([season, units]) => ({ season, units, value: `s${season ?? ""}`, label: seasonLabel(season) }));
});
const hasSeasons = computed(() => Boolean(chosen.value && !isBook(chosen.value) && seasons.value.some((entry) => entry.season !== null)));
/** Die Staffel steht schon in der Überschrift der Gruppe */
const labelOf = (unit: MediaUnit) => unitLabel(hasSeasons.value && unit.number !== null && !isChapter(unit.type) ? { ...unit, season: null } : unit);

watch(mediaId, () => (part.value = ""));
// Ein Titel kann wegfallen, wenn dort kein Wort mehr wartet oder eine andere Sprache gewählt ist
watch(
  () => props.media,
  () => {
    if (!chosen.value) mediaId.value = 0;
    else if (part.value && ![...seasons.value.map((entry) => entry.value), ...chosen.value.units.map((unit) => `u${unit.id}`)].includes(part.value)) part.value = "";
  },
);
watch([mediaId, part], () => {
  const entry = chosen.value;
  const unit = entry?.units.find((candidate) => part.value === `u${candidate.id}`);
  const season = seasons.value.find((candidate) => part.value === candidate.value);
  if (!entry) scope.value = null;
  else if (unit) scope.value = { mediaUnitId: unit.id };
  else scope.value = { mediaId: entry.id, ...(season && { season: season.season }) };
  emit("named", entry && [entry.title, unit ? unitLabel(unit) : season?.label].filter(Boolean).join(" "));
});
</script>

<template>
  <label>
    {{ t("Words from") }}
    <select v-model="mediaId" :disabled="disabled">
      <option :value="0">{{ t("All titles") }}</option>
      <optgroup v-for="group in groups" :key="group.kind" :label="t(kindLabels[group.kind])">
        <option v-for="entry in group.entries" :key="entry.id" :value="entry.id">{{ mixed ? `${entry.title} (${languageName(entry.language)})` : entry.title }}</option>
      </optgroup>
    </select>
  </label>
  <label v-if="chosen && chosen.units.length > 1">
    {{ isBook(chosen) ? t("Chapter") : t("Season or episode") }}
    <select v-model="part" :disabled="disabled">
      <option value="">{{ isBook(chosen) ? t("Whole book") : t("Whole series") }}</option>
      <template v-if="hasSeasons">
        <optgroup v-for="entry in seasons" :key="entry.value" :label="entry.label">
          <option :value="entry.value">{{ t("{season}, all episodes", { season: entry.label }) }}</option>
          <option v-for="unit in entry.units" :key="unit.id" :value="`u${unit.id}`">{{ labelOf(unit) }}</option>
        </optgroup>
      </template>
      <template v-else>
        <option v-for="unit in chosen.units" :key="unit.id" :value="`u${unit.id}`">{{ unitLabel(unit) }}</option>
      </template>
    </select>
  </label>
</template>
