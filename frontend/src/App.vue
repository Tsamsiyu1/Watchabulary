<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from "vue";
import { useRouter } from "vue-router";

import { currentUser, logout } from "./auth";
import ModeToggle from "./components/ModeToggle.vue";
import { currentScene } from "./scene";
import { dueCounts, learningMode, loadSettings, saveLearningMode } from "./settings";

const router = useRouter();
// Der Player (mit hls.js) wird erst geladen, wenn jemand eine Szene ansieht
const ScenePlayer = defineAsyncComponent(() => import("./components/ScenePlayer.vue"));

// Einstellungen laden, sobald jemand angemeldet ist
watch(
  () => currentUser.value?.id,
  (id) => id && loadSettings(),
  { immediate: true },
);

const dueTotal = computed(() => (dueCounts.value ? dueCounts.value.new + dueCounts.value.learning + dueCounts.value.review : 0));

async function signOut() {
  await logout();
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
      <RouterLink to="/lernen" class="review-link">
        Lernen<span v-if="dueTotal" class="due-pill">{{ dueTotal }}</span>
      </RouterLink>
      <span class="muted">Lernen nach</span>
      <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      <RouterLink to="/konto" class="user-link">{{ currentUser.displayName }}</RouterLink>
      <button type="button" class="link" @click="signOut">Abmelden</button>
    </div>
  </header>
  <main class="container">
    <RouterView />
  </main>
  <ScenePlayer v-if="currentScene" :scene="currentScene" />
</template>
