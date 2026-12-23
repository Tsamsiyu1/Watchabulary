<script setup lang="ts">
import { install, installPrompt, isApple } from "../install";
import { t } from "../i18n";
</script>

<template>
  <button v-if="installPrompt" type="button" @click="install">{{ t("Install app") }}</button>
  <p v-else-if="isApple">{{ t("Tap the Share button in Safari, then “Add to Home Screen”.") }}</p>
  <p v-else>{{ t("Open the menu of your browser and choose “Install app” or “Add to Home screen”.") }}</p>
</template>
