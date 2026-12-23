<script setup lang="ts">
import { canDetectMobileData, videoMode } from "../videos";
import { t } from "../i18n";
</script>

<template>
  <section class="card">
    <h2>{{ t("Videos") }}</h2>
    <p class="muted">{{ t("Applies to this device only. When videos are off, their sound is not loaded either.") }}</p>
    <div class="stack">
      <label>
        {{ t("Play videos") }}
        <select v-model="videoMode">
          <option value="always">{{ t("Always") }}</option>
          <option value="no-mobile-data">{{ t("Not on mobile data") }}</option>
          <option value="never">{{ t("Never") }}</option>
        </select>
      </label>
    </div>
    <p v-if="videoMode === 'no-mobile-data' && !canDetectMobileData" class="error" role="alert">
      {{ t("This browser does not tell apps whether you are on mobile data, so videos would still play. It works in Chrome on Android. Choose “Never” while you are out.") }}
    </p>
  </section>
</template>
