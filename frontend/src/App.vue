<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from "vue";
import { useRoute } from "vue-router";

import { currentUser } from "./auth";
import BottomNav from "./components/BottomNav.vue";
import InstallOffer from "./components/InstallOffer.vue";
import ModeToggle from "./components/ModeToggle.vue";
import KanjiDialog from "./components/KanjiDialog.vue";
import { showBadge } from "./install";
import { closeKanji, kanjiTrail } from "./kanji";
import { loadReminder } from "./reminder";
import { closeScene, currentScene } from "./scene";
import { dueCounts, forgetSettings, languagesChosen, learningMode, saveLearningMode, settingsOf } from "./settings";
import { useSignOut } from "./sign-out";
import { videosAllowed } from "./videos";
import { t } from "./i18n";

const route = useRoute();
const signOut = useSignOut();
// Der Player (mit hls.js) wird erst geladen, wenn jemand eine Szene ansieht
const ScenePlayer = defineAsyncComponent(() => import("./components/ScenePlayer.vue"));

// Einstellungen laden, sobald jemand angemeldet ist
watch(
  () => currentUser.value?.id,
  (id) => {
    if (!id) return forgetSettings();
    settingsOf(id).catch(() => {});
    loadReminder().catch(() => {});
  },
  { immediate: true },
);

watch(() => route.fullPath, closeKanji);

const dueTotal = computed(() => (dueCounts.value ? dueCounts.value.new + dueCounts.value.learning + dueCounts.value.review : 0));

watch(dueTotal, showBadge);
// Unterwegs vom WLAN in mobile Daten gewechselt: Auch der große Player lädt dann nichts mehr
watch(videosAllowed, (allowed) => allowed || closeScene());
</script>

<template>
  <header :class="['topbar', { 'signed-in': currentUser && languagesChosen }]">
    <RouterLink to="/" class="brand">
      <span class="brand-mark">見</span>
      Watchabulary
    </RouterLink>
    <div v-if="currentUser && languagesChosen" class="topbar-setting">
      <RouterLink to="/" class="review-link">{{ t("Dashboard") }}</RouterLink>
      <RouterLink to="/library" class="review-link">{{ t("Library") }}</RouterLink>
      <RouterLink to="/review" class="review-link">
        {{ t("Review") }}<span v-if="dueTotal" class="due-pill">{{ dueTotal }}</span>
      </RouterLink>
      <RouterLink to="/stats" class="review-link">{{ t("Statistics") }}</RouterLink>
      <span class="muted mode-label">{{ t("Learn by") }}</span>
      <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      <RouterLink v-if="currentUser.isAdmin" to="/settings" class="icon-link" :title="t('Server settings')" :aria-label="t('Server settings')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.08l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.18-2.8l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.8 1.18l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
          />
        </svg>
      </RouterLink>
      <RouterLink to="/account" class="user-link">{{ currentUser.displayName }}</RouterLink>
      <button type="button" class="link" @click="signOut">{{ t("Sign out") }}</button>
    </div>
  </header>
  <main class="container">
    <!-- Nicht beim Lernen, dort gehört der Platz der Karte -->
    <InstallOffer v-if="route.name && !['review', 'exam', 'brush-up', 'watch'].includes(String(route.name)) && languagesChosen" />
    <RouterView />
  </main>
  <!-- Beim Lernen gehört der ganze Bildschirm der Karte, zurück geht es dort über den Link oben -->
  <BottomNav v-if="currentUser && languagesChosen && !['review', 'exam', 'brush-up'].includes(String(route.name))" :due="dueTotal" />
  <KanjiDialog v-if="kanjiTrail.length" :character="kanjiTrail[kanjiTrail.length - 1]" />
  <ScenePlayer v-if="currentScene" :scene="currentScene" />
</template>
