<script setup lang="ts">
import { dismissOffer, offerInstall } from "../install";
import InstallSteps from "./InstallSteps.vue";
import { t } from "../i18n";
</script>

<template>
  <aside v-if="offerInstall" class="card install-offer" :aria-label="t('Install the app')">
    <img src="/icons/icon-192.png" alt="" width="48" height="48" />
    <div>
      <strong>{{ t("Get the Watchabulary app") }}</strong>
      <InstallSteps />
    </div>
    <button type="button" class="link" @click="dismissOffer">{{ t("Not now") }}</button>
  </aside>
</template>
