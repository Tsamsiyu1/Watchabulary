<script setup lang="ts">
import type { LibraryRef } from "../api/client";
import { libraryName } from "../libraries";

defineProps<{ libraries: LibraryRef[]; label: string; disabled?: boolean }>();
const selected = defineModel<number>();
</script>

<template>
  <label>
    {{ label }}
    <select v-model="selected" :disabled="disabled">
      <option v-for="library in libraries" :key="library.id" :value="library.id">{{ libraryName(library) }}</option>
    </select>
  </label>
</template>
