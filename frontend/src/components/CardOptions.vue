<script setup lang="ts">
import { ref } from "vue";

import { authConfig } from "../auth";
import { t } from "../i18n";
import { canPlay, videoMode, videosAllowed } from "../videos";
import ModalDialog from "./ModalDialog.vue";
import PlaybackSwitches from "./PlaybackSwitches.vue";

/** Zahnrad auf der Lernseite, dahinter alle Schalter für die Karte. */
const open = ref(false);
</script>

<template>
  <button type="button" class="icon-link card-options" :title="t('Card options')" :aria-label="t('Card options')" @mousedown.prevent @click="open = true">
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path
        d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.08l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.18-2.8l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.8 1.18l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
      />
    </svg>
  </button>
  <ModalDialog v-if="open" small :title="t('Card options')" @close="open = false">
    <PlaybackSwitches :scenes="canPlay" />
    <p v-if="authConfig.jellyfin?.connected && !videosAllowed" class="muted videos-off">
      {{ videoMode === "never" ? t("Videos are off on this device.") : t("Videos are off on mobile data.") }}
      <RouterLink :to="{ name: 'account' }" class="text-link">{{ t("Change") }}</RouterLink>
    </p>
  </ModalDialog>
</template>
