<script setup lang="ts">
import type { LearningMode } from "../api/client";

defineProps<{ modelValue: LearningMode }>();
defineEmits<{ "update:modelValue": [LearningMode] }>();

const options: { value: LearningMode; label: string; hint: string }[] = [
  { value: "form", label: "Forms", hint: "Each form separately, as it appears in the text (食べました)" },
  { value: "lemma", label: "Base form", hint: "All forms count towards the base form (食べる)" },
];
</script>

<template>
  <div class="segmented" role="radiogroup" aria-label="Learning mode">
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
