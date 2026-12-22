<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from "vue";
import { useRouter } from "vue-router";

import { currentUser, logout } from "./auth";
import ModeToggle from "./components/ModeToggle.vue";
import { showBadge } from "./install";
import { loadReminder, turnOffReminder } from "./reminder";
import { currentScene } from "./scene";
import { dueCounts, learningMode, loadSettings, saveLearningMode } from "./settings";

const router = useRouter();
// Der Player (mit hls.js) wird erst geladen, wenn jemand eine Szene ansieht
const ScenePlayer = defineAsyncComponent(() => import("./components/ScenePlayer.vue"));

// Einstellungen laden, sobald jemand angemeldet ist
watch(
  () => currentUser.value?.id,
  (id) => {
    if (!id) return;
    loadSettings();
    loadReminder().catch(() => {});
  },
  { immediate: true },
);

const dueTotal = computed(() => (dueCounts.value ? dueCounts.value.new + dueCounts.value.learning + dueCounts.value.review : 0));

watch(dueTotal, showBadge);

async function signOut() {
  // Auf einem abgemeldeten Gerät soll niemand mehr erinnert werden. Klappt das nicht, geht das Abmelden vor.
  await turnOffReminder().catch(() => {});
  await logout();
  showBadge(0);
  router.push({ name: "login" });
}
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">
      <span class="brand-mark">見</span>
      Watchabulary
    </RouterLink>
    <div v-if="currentUser" class="topbar-setting">
      <RouterLink to="/review" class="review-link">
        Review<span v-if="dueTotal" class="due-pill">{{ dueTotal }}</span>
      </RouterLink>
      <RouterLink to="/lists" class="review-link">Lists</RouterLink>
      <RouterLink to="/stats" class="review-link">Statistics</RouterLink>
      <span class="muted mode-label">Learn by</span>
      <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      <RouterLink v-if="currentUser.isAdmin" to="/settings" class="icon-link" title="Server settings" aria-label="Server settings">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.08l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.18-2.8l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.8 1.18l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
          />
        </svg>
      </RouterLink>
      <RouterLink to="/account" class="user-link">{{ currentUser.displayName }}</RouterLink>
      <button type="button" class="link" @click="signOut">Sign out</button>
    </div>
  </header>
  <main class="container">
    <RouterView />
  </main>
  <ScenePlayer v-if="currentScene" :scene="currentScene" />
</template>
