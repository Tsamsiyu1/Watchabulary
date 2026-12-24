<script setup lang="ts">
import { computed } from "vue";

import { countLabel, type Media } from "../api/client";
import { t } from "../i18n";
import { kindOf } from "../library";
import { learningMode } from "../settings";
import MediaPoster from "./MediaPoster.vue";
import StudyButton from "./StudyButton.vue";

/** Eine Serie, ein Film oder ein Buch als Poster, mit Fortschritt und dem Knopf zum Lernen. */
const props = defineProps<{ entry: Media }>();
defineEmits<{ changed: [] }>();

const studyState = { all: "on", some: "some" } as const;
const kind = computed(() => kindOf(props.entry));
const to = computed(() =>
  kind.value === "movies" ? { name: "episode", params: { id: props.entry.units[0].id } } : { name: "series", params: { id: props.entry.id } },
);
const subtitle = computed(() => {
  const { author, units, progress } = props.entry;
  if (kind.value === "books") return [author, countLabel(units.length, "chapter")].filter(Boolean).join(" · ");
  if (kind.value === "series") return countLabel(units.length, "episode");
  return t(learningMode.value === "form" ? "{learned} / {total} forms" : "{learned} / {total} words", { learned: progress.learned, total: progress.total - progress.ignored });
});
</script>

<template>
  <div class="poster-item">
    <RouterLink :to="to" class="poster-link">
      <MediaPoster :src="entry.artwork.posterUrl" :title="entry.title" :subtitle="subtitle" :progress="entry.progress" :media-id="entry.id" />
    </RouterLink>
    <StudyButton
      overlay
      :target="{ mediaId: entry.id }"
      :name="entry.title"
      :state="entry.studying ? studyState[entry.studying] : 'off'"
      :book="kind === 'books'"
      @changed="$emit('changed')"
    />
  </div>
</template>
