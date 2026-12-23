<script setup lang="ts">
import { levelName, levelTest } from "../languages";
import { learningLanguage } from "../settings";

defineProps<{ level: number | null }>();
</script>

<template>
  <span v-if="level" :class="['jlpt-badge', `jlpt-n${level}`]" :title="`${levelTest(learningLanguage)} ${levelName(learningLanguage, level)}`">{{ levelName(learningLanguage, level) }}</span>
</template>
