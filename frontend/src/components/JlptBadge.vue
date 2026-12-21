<script setup lang="ts">
defineProps<{ level: number | null }>();
</script>

<template>
  <span v-if="level" :class="['jlpt-badge', `jlpt-n${level}`]" :title="`JLPT N${level}`">N{{ level }}</span>
</template>
