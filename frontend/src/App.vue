<script setup lang="ts">
import { watch } from "vue";
import { useRouter } from "vue-router";

import { currentUser, logout } from "./auth";
import ModeToggle from "./components/ModeToggle.vue";
import { learningMode, loadSettings, saveLearningMode } from "./settings";

const router = useRouter();

// Einstellungen laden, sobald jemand angemeldet ist
watch(
  () => currentUser.value?.id,
  (id) => id && loadSettings(),
  { immediate: true },
);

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
      <span class="muted">Lernen nach</span>
      <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      <RouterLink to="/konto" class="user-link">{{ currentUser.displayName ?? currentUser.username }}</RouterLink>
      <button type="button" class="link" @click="signOut">Abmelden</button>
    </div>
  </header>
  <main class="container">
    <RouterView />
  </main>
</template>
