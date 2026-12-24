<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { t, type MessageKey } from "../i18n";

/** Navigation am unteren Rand, nur auf dem Handy zu sehen (siehe style.css). */
defineProps<{ due: number }>();

const tabs: { to: string; label: MessageKey; routes: string[]; icon: string[] }[] = [
  {
    to: "/",
    label: "Dashboard",
    routes: ["home", "jlpt"],
    icon: ["M3 11l9-8 9 8", "M5 9.5V21h14V9.5", "M10 21v-6h4v6"],
  },
  {
    to: "/library",
    label: "Library",
    routes: ["library", "next", "series", "episode"],
    icon: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  },
  { to: "/review", label: "Review", routes: ["review"], icon: ["M8 3h11a2 2 0 0 1 2 2v11", "M5 7h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"] },
  { to: "/stats", label: "Statistics", routes: ["stats"], icon: ["M5 20v-7", "M12 20V4", "M19 20v-11"] },
  {
    to: "/account",
    label: "Account",
    routes: ["account", "lists", "list", "settings", "connections"],
    icon: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21a8 8 0 0 1 16 0"],
  },
];

const route = useRoute();
const current = computed(() => String(route.name));
</script>

<template>
  <nav class="bottom-nav" :aria-label="t('Main')">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.to"
      :to="tab.to"
      :class="{ active: tab.routes.includes(current) }"
      :aria-current="tab.routes.includes(current) ? 'page' : undefined"
    >
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-for="path in tab.icon" :key="path" :d="path" />
      </svg>
      {{ t(tab.label) }}
      <span v-if="tab.to === '/review' && due" class="due-pill" :aria-label="t('{due} due', { due })">{{ due > 99 ? "99+" : due }}</span>
    </RouterLink>
  </nav>
</template>
