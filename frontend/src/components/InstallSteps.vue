<script setup lang="ts">
import { install, installPrompt, isApple } from "../install";
</script>

<template>
  <button v-if="installPrompt" type="button" @click="install">Install app</button>
  <p v-else-if="isApple">Tap the Share button in Safari, then “Add to Home Screen”.</p>
  <p v-else>Open the menu of your browser and choose “Install app” or “Add to Home screen”.</p>
</template>
