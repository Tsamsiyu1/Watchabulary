<script setup lang="ts">
import { onMounted } from "vue";

import ModeToggle from "./components/ModeToggle.vue";
import { learningMode, loadSettings, saveLearningMode } from "./settings";

onMounted(loadSettings);
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">
      <span class="brand-mark">見</span>
      Watchabulary
    </RouterLink>
    <div class="topbar-setting">
      <span class="muted">Lernen nach</span>
      <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
    </div>
  </header>
  <main class="container">
    <RouterView />
  </main>
</template>
