<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute } from "vue-router";

import ApiAccess from "../components/ApiAccess.vue";
import AppearanceSettings from "../components/AppearanceSettings.vue";
import LanguageForm from "../components/LanguageForm.vue";
import ExamSettings from "../components/ExamSettings.vue";
import AnkiExport from "../components/AnkiExport.vue";
import ProgressBackup from "../components/ProgressBackup.vue";
import ModeToggle from "../components/ModeToggle.vue";
import { languageName, levelTest } from "../languages";
import { hasLearningLanguage, largePlayer, learningLanguage, learningMode, newCardOrder, newCardsPerDay, newWordRounds, saveLearningMode, saveTrainerSettings } from "../settings";
import { useSignOut } from "../sign-out";

import {
  authConfig,
  currentUser,
  oidcError,
  oidcOtherAddress,
  savePassword as save,
  startOidc,
  unlinkOidc,
  type User,
} from "../auth";
import PhoneSettings from "../components/PhoneSettings.vue";
import VideoSettings from "../components/VideoSettings.vue";
import TextWith from "../components/TextWith.vue";
import { t } from "../i18n";

const signOut = useSignOut();

const message = ref<string | null>(null);
const error = ref<string | null>(oidcError(useRoute().query.error));

const currentPassword = ref("");
const newPassword = ref("");

async function run(action: () => Promise<User | null>, success: string) {
  message.value = null;
  error.value = null;
  try {
    await action();
    message.value = success;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function savePassword() {
  const hadPassword = currentUser.value?.hasPassword;
  await run(
    () => save(hadPassword ? currentPassword.value : undefined, newPassword.value),
    hadPassword ? t("Password changed.") : t("Password set. You can now sign in with it, too."),
  );
  currentPassword.value = "";
  newPassword.value = "";
}

const newPerDay = ref(newCardsPerDay.value);
watch(newCardsPerDay, (value) => (newPerDay.value = value));
const order = ref(newCardOrder.value);
watch(newCardOrder, (value) => (order.value = value));
const rounds = ref(newWordRounds.value);
watch(newWordRounds, (value) => (rounds.value = value));
const large = ref(largePlayer.value);
watch(largePlayer, (value) => (large.value = value));

async function saveTrainer() {
  message.value = null;
  error.value = null;
  try {
    await saveTrainerSettings({ newCardsPerDay: Number(newPerDay.value), newCardOrder: order.value, newWordRounds: rounds.value, largePlayer: large.value });
    message.value = t("Setting saved.");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function linkOidc() {
  message.value = null;
  error.value = null;
  try {
    await startOidc("link", "/account", "/account");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
</script>

<template>
  <div v-if="currentUser" class="account">
    <RouterLink to="/" class="muted back">← {{ t("Dashboard") }}</RouterLink>
    <h1>{{ t("Account") }}</h1>
    <p class="muted">
      <TextWith text="Signed in as {bold}"><template #bold><strong>{{ currentUser.displayName }}</strong></template></TextWith>
      <template v-if="currentUser.displayName.toLowerCase() !== currentUser.username"> ({{ currentUser.username }})</template>
      <template v-if="currentUser.isAdmin"> · {{ t("Admin") }}</template>
    </p>

    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>

    <!-- Steht am Computer in der Kopfzeile, die es auf dem Handy nicht gibt -->
    <section class="card phone-only account-menu">
      <div>
        <span>{{ t("Learn by") }}</span>
        <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      </div>
      <RouterLink v-if="currentUser.isAdmin" to="/settings" class="button">{{ t("Server settings") }}</RouterLink>
      <button type="button" @click="signOut">{{ t("Sign out") }}</button>
    </section>

    <section class="card">
      <h2>{{ t("Vocabulary lists") }}</h2>
      <p class="muted">{{ t("Collect words, for example for one anime, and pass the list on as a file.") }}</p>
      <RouterLink :to="{ name: 'lists' }" class="button account-lists">{{ t("Open lists") }}</RouterLink>
    </section>

    <section class="card">
      <h2>{{ t("Languages") }}</h2>
      <p class="muted">{{ t("You only see titles and words in the language you learn. If you switch, your progress is kept.") }}</p>
      <LanguageForm @saved="message = hasLearningLanguage ? t('You are learning {language} now.', { language: languageName(learningLanguage) }) : t('Language saved.')" />
    </section>

    <section v-if="authConfig.passwordLogin" class="card">
      <h2>{{ currentUser.hasPassword ? t("Change password") : t("Set password") }}</h2>
      <p v-if="!currentUser.hasPassword" class="muted">
        {{ t("Your account has no password of its own yet. With one you can also sign in directly.") }}
      </p>
      <form class="stack" @submit.prevent="savePassword">
        <label v-if="currentUser.hasPassword">
          {{ t("Current password") }}
          <input v-model="currentPassword" type="password" autocomplete="current-password" required />
        </label>
        <label>
          {{ t("New password (at least 8 characters)") }}
          <input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <button type="submit">{{ t("Save") }}</button>
      </form>
    </section>

    <section class="card">
      <h2>{{ t("Vocabulary trainer") }}</h2>
      <p class="muted">{{ t("How many new words are added per day. Due reviews are always shown.") }}</p>
      <form class="stack" @submit.prevent="saveTrainer">
        <label>
          {{ t("New cards per day") }}
          <input v-model.number="newPerDay" type="number" min="0" max="500" required />
        </label>
        <label>
          {{ t("Order of new words") }}
          <select v-model="order">
            <option value="appearance">{{ t("First appearance, as in the series or book") }}</option>
            <option value="easy">{{ t("Easy words first, by {levelTest} level", { levelTest: levelTest(learningLanguage) }) }}</option>
            <option value="common">{{ t("Most common words first") }}</option>
          </select>
        </label>
        <label>
          {{ t("How you learn new words") }}
          <select v-model="rounds">
            <option :value="true">{{ t("In small rounds of 2 or 3 words") }}</option>
            <option :value="false">{{ t("One card at a time, as in Anki") }}</option>
          </select>
          <small v-if="rounds" class="muted">{{ t("You see each new word, then practise it with the learning methods you have switched on below, mixed with the others. After that it is reviewed as usual.") }}</small>
        </label>
        <label>
          {{ t("Video on the card") }}
          <select v-model="large">
            <option :value="false">{{ t("Small") }}</option>
            <option :value="true">{{ t("Large, across the whole card") }}</option>
          </select>
        </label>
        <button type="submit">{{ t("Save") }}</button>
      </form>
    </section>

    <ExamSettings />

    <VideoSettings v-if="authConfig.jellyfin?.connected" />

    <AppearanceSettings />

    <ProgressBackup />
    <AnkiExport />

    <PhoneSettings />

    <ApiAccess />

    <section v-if="authConfig.oidc" class="card">
      <h2>{{ authConfig.oidc.name }}</h2>
      <template v-if="currentUser.oidcLinked">
        <p>{{ t("Your account is linked. You can sign in with {name}.", { name: authConfig.oidc.name }) }}</p>
        <button v-if="authConfig.passwordLogin" type="button" @click="run(unlinkOidc, `${authConfig.oidc.name} unlinked.`)">{{ t("Unlink") }}</button>
      </template>
      <p v-else-if="oidcOtherAddress()" class="muted">
        <TextWith text="To link your account, open Watchabulary at {link}."><template #link><a :href="`${authConfig.oidc.url}/account`">{{ authConfig.oidc.url }}</a></template></TextWith>
      </p>
      <template v-else>
        <p class="muted">{{ t("Link your account to sign in with {name} and keep your learning progress.", { name: authConfig.oidc.name }) }}</p>
        <button type="button" @click="linkOidc">{{ t("Link") }}</button>
      </template>
    </section>
  </div>
</template>
