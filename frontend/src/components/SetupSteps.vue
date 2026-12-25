<script setup lang="ts">
import { t } from "../i18n";

/** Wie weit man bei der Einrichtung nach der ersten Anmeldung ist */
const steps = ["languages", "trainer", "methods", "tutorial"] as const;
const props = defineProps<{ step: (typeof steps)[number] }>();
</script>

<template>
  <div class="setup-steps">
    <span class="muted">{{ t("Step {step} of {total}", { step: steps.indexOf(props.step) + 1, total: steps.length }) }}</span>
    <div aria-hidden="true">
      <i v-for="(entry, index) in steps" :key="entry" :class="{ done: index <= steps.indexOf(props.step) }" />
    </div>
  </div>
</template>
