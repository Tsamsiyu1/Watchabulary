<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { authConfig } from "../auth";
import AppTutorial from "../components/AppTutorial.vue";
import ExamSettings from "../components/ExamSettings.vue";
import SetupSteps from "../components/SetupSteps.vue";
import TrainerSettings from "../components/TrainerSettings.vue";
import VideoSettings from "../components/VideoSettings.vue";
import { t } from "../i18n";
import { redirectTarget } from "../redirect";
import { finishSetup } from "../settings";

/** Nach der Wahl der Sprachen: wie man lernen möchte, danach ein kurzes Tutorial. */
const props = defineProps<{ step: "trainer" | "methods" | "tutorial"; /** Nur das Tutorial, von der Kontoseite aus */ again?: boolean }>();

const route = useRoute();
const router = useRouter();
const busy = ref(false);
const error = ref<string | null>(null);

watch(() => props.step, () => window.scrollTo(0, 0));

const open = (step: "trainer" | "methods" | "tutorial") => router.push({ name: "welcome", params: { step }, query: route.query });

async function finish() {
  if (props.again) return router.push({ name: "account" });
  busy.value = true;
  error.value = null;
  try {
    await finishSetup();
    await router.replace(redirectTarget(route.query));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="setup-flow">
    <SetupSteps v-if="!again" :step="step" />
    <h1>{{ step === "tutorial" ? t("How Watchabulary works") : t("How do you want to learn?") }}</h1>
    <p v-if="step !== 'tutorial'" class="muted">{{ t("You can leave everything as it is and change it later under Account.") }}</p>

    <template v-if="step === 'trainer'">
      <TrainerSettings setup @saved="open('methods')" />
      <div class="setup-actions">
        <button type="button" @click="router.push({ name: 'languages', query: route.query })">{{ t("Back") }}</button>
        <button type="submit" form="trainer-settings" class="primary">{{ t("Continue") }}</button>
      </div>
    </template>
    <template v-else-if="step === 'methods'">
      <ExamSettings />
      <VideoSettings v-if="authConfig.jellyfin?.connected" />
      <div class="setup-actions">
        <button type="button" @click="open('trainer')">{{ t("Back") }}</button>
        <button type="button" class="primary" @click="open('tutorial')">{{ t("Continue") }}</button>
      </div>
    </template>
    <AppTutorial v-else :busy="busy" :done-label="again ? t('Done') : t('Start learning')" @back="again ? finish() : open('methods')" @done="finish" />
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </div>
</template>
