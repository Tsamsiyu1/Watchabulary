<script setup lang="ts">
import { canDetectMobileData, videoMode } from "../videos";
</script>

<template>
  <section class="card">
    <h2>Videos</h2>
    <p class="muted">Applies to this device only. When videos are off, their sound is not loaded either.</p>
    <div class="stack">
      <label>
        Play videos
        <select v-model="videoMode">
          <option value="always">Always</option>
          <option value="no-mobile-data">Not on mobile data</option>
          <option value="never">Never</option>
        </select>
      </label>
    </div>
    <p v-if="videoMode === 'no-mobile-data' && !canDetectMobileData" class="error" role="alert">
      This browser does not tell apps whether you are on mobile data, so videos would still play. It works in Chrome on Android.
      Choose “Never” while you are out.
    </p>
  </section>
</template>
