<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";

import LanguageForm from "../components/LanguageForm.vue";
import SetupSteps from "../components/SetupSteps.vue";
import { redirectTarget } from "../redirect";
import { setupDone } from "../settings";
import { useSignOut } from "../sign-out";
import { t } from "../i18n";

/** Nach der ersten Anmeldung: erst die eigene Sprache, dann die, die man lernen will. */
const route = useRoute();
const router = useRouter();
const signOut = useSignOut();

/** Beim ersten Mal geht es mit den übrigen Einstellungen weiter */
function done() {
  if (setupDone.value) router.replace(redirectTarget(route.query));
  else router.push({ name: "welcome", query: route.query });
}
</script>

<template>
  <div class="auth">
    <div class="card auth-card">
      <SetupSteps v-if="!setupDone" step="languages" />
      <h1>{{ t("Choose your languages") }}</h1>
      <p class="muted hint">{{ t("You only see series, movies and books in the language you learn. You can change this later under Account.") }}</p>
      <LanguageForm first @saved="done" />
      <button type="button" class="link" @click="signOut">{{ t("Sign out") }}</button>
    </div>
  </div>
</template>
