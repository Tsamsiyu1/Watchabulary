<script setup lang="ts">
import { computed, ref } from "vue";

import { api, type StudyTarget } from "../api/client";
import { refreshDueCounts } from "../settings";

/** Serie, Staffel oder Folge lernen bzw. nicht mehr lernen. Auf Bildern (overlay) oder als normaler Knopf. */
const props = defineProps<{
  target: StudyTarget;
  /** Name für Screenreader, z. B. "Detektiv Conan, Season 2" */
  name: string;
  /** some = nur einzelne Staffeln oder Folgen */
  state: "on" | "some" | "off";
  /** Schon durch das hier dabei ("series" oder "season"), lässt sich nur dort abschalten */
  includedBy?: "series" | "season" | null;
  overlay?: boolean;
  /** Buch oder Kapitel statt Serie und Folge */
  book?: boolean;
}>();
const emit = defineEmits<{ changed: [] }>();

const busy = ref(false);
const failed = ref<string | null>(null);
const on = computed(() => props.state === "on");
const label = computed(() => (on.value ? "✓ Studying" : props.state === "some" ? "+ Study all" : "+ Study"));
const hint = computed(() => {
  if (failed.value) return failed.value;
  if (props.includedBy) return `Included because you study the whole ${props.book ? "book" : props.includedBy}`;
  if (on.value) return "Stop studying. Words you have already started stay in your trainer.";
  if (props.book) return props.target.mediaUnitId === undefined ? "Study all words of this book" : "Study all words of this chapter";
  return props.target.mediaUnitId === undefined
    ? "Study all words, including those from episodes added later"
    : "Study all words of this episode";
});

async function toggle() {
  if (busy.value) return;
  busy.value = true;
  failed.value = null;
  try {
    await (on.value ? api.stopStudy(props.target) : api.startStudy(props.target));
    emit("changed");
    await refreshDueCounts();
  } catch (e) {
    failed.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    :class="['study-button', { on, overlay }]"
    :aria-pressed="on"
    :aria-label="`Study ${name}`"
    :title="hint"
    :disabled="busy || Boolean(includedBy)"
    @click="toggle"
  >
    {{ busy ? "…" : failed ? "Failed, try again" : label }}
  </button>
</template>
