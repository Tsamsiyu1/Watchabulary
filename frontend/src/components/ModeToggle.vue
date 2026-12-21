<script setup lang="ts">
import type { LearningMode } from "../api/client";

defineProps<{ modelValue: LearningMode }>();
defineEmits<{ "update:modelValue": [LearningMode] }>();

const options: { value: LearningMode; label: string; hint: string }[] = [
  { value: "form", label: "Formen", hint: "Jede Form einzeln, so wie sie im Text steht (食べました)" },
  { value: "lemma", label: "Grundform", hint: "Alle Formen zählen zur Grundform (食べる)" },
];
</script>

<template>
  <div class="segmented" role="radiogroup" aria-label="Lernmodus">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="modelValue === option.value"
      :class="{ active: modelValue === option.value }"
      :title="option.hint"
      @click="$emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
