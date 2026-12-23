<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute } from "vue-router";

import ApiAccess from "../components/ApiAccess.vue";
import AppearanceSettings from "../components/AppearanceSettings.vue";
import LanguageForm from "../components/LanguageForm.vue";
import AnkiExport from "../components/AnkiExport.vue";
import ProgressBackup from "../components/ProgressBackup.vue";
import ModeToggle from "../components/ModeToggle.vue";
import { languageNames, levelTest } from "../languages";
import { hasLearningLanguage, largePlayer, learningLanguage, learningMode, newCardOrder, newCardsPerDay, saveLearningMode, saveTrainerSettings } from "../settings";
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
    hadPassword ? "Password changed." : "Password set. You can now sign in with it, too.",
  );
  currentPassword.value = "";
  newPassword.value = "";
}

const newPerDay = ref(newCardsPerDay.value);
watch(newCardsPerDay, (value) => (newPerDay.value = value));
const order = ref(newCardOrder.value);
watch(newCardOrder, (value) => (order.value = value));
const large = ref(largePlayer.value);
watch(largePlayer, (value) => (large.value = value));

async function saveTrainer() {
  message.value = null;
  error.value = null;
  try {
    await saveTrainerSettings({ newCardsPerDay: Number(newPerDay.value), newCardOrder: order.value, largePlayer: large.value });
    message.value = "Setting saved.";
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
    <RouterLink to="/" class="muted back">← Library</RouterLink>
    <h1>Account</h1>
    <p class="muted">
      Signed in as <strong>{{ currentUser.displayName }}</strong>
      <template v-if="currentUser.displayName.toLowerCase() !== currentUser.username"> ({{ currentUser.username }})</template>
      <template v-if="currentUser.isAdmin"> · Admin</template>
    </p>

    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>

    <!-- Steht am Computer in der Kopfzeile, die es auf dem Handy nicht gibt -->
    <section class="card phone-only account-menu">
      <div>
        <span>Learn by</span>
        <ModeToggle :model-value="learningMode" @update:model-value="saveLearningMode" />
      </div>
      <RouterLink v-if="currentUser.isAdmin" to="/settings" class="button">Server settings</RouterLink>
      <button type="button" @click="signOut">Sign out</button>
    </section>

    <section class="card">
      <h2>Languages</h2>
      <p class="muted">You only see titles and words in the language you learn. If you switch, your progress is kept.</p>
      <LanguageForm @saved="message = hasLearningLanguage ? `You are learning ${languageNames[learningLanguage]} now.` : 'Language saved.'" />
    </section>

    <section v-if="authConfig.passwordLogin" class="card">
      <h2>{{ currentUser.hasPassword ? "Change password" : "Set password" }}</h2>
      <p v-if="!currentUser.hasPassword" class="muted">
        Your account has no password of its own yet. With one you can also sign in directly.
      </p>
      <form class="stack" @submit.prevent="savePassword">
        <label v-if="currentUser.hasPassword">
          Current password
          <input v-model="currentPassword" type="password" autocomplete="current-password" required />
        </label>
        <label>
          New password (at least 8 characters)
          <input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <button type="submit">Save</button>
      </form>
    </section>

    <section class="card">
      <h2>Vocabulary trainer</h2>
      <p class="muted">How many new words are added per day. Due reviews are always shown.</p>
      <form class="stack" @submit.prevent="saveTrainer">
        <label>
          New cards per day
          <input v-model.number="newPerDay" type="number" min="0" max="500" required />
        </label>
        <label>
          Order of new words
          <select v-model="order">
            <option value="appearance">First appearance, as in the series or book</option>
            <option value="easy">Easy words first, by {{ levelTest(learningLanguage) }} level</option>
            <option value="common">Most common words first</option>
          </select>
        </label>
        <label>
          Video on the card
          <select v-model="large">
            <option :value="false">Small</option>
            <option :value="true">Large, across the whole card</option>
          </select>
        </label>
        <button type="submit">Save</button>
      </form>
    </section>

    <VideoSettings v-if="authConfig.jellyfin?.connected" />

    <AppearanceSettings />

    <ProgressBackup />
    <AnkiExport />

    <PhoneSettings />

    <ApiAccess />

    <section v-if="authConfig.oidc" class="card">
      <h2>{{ authConfig.oidc.name }}</h2>
      <template v-if="currentUser.oidcLinked">
        <p>Your account is linked. You can sign in with {{ authConfig.oidc.name }}.</p>
        <button v-if="authConfig.passwordLogin" type="button" @click="run(unlinkOidc, `${authConfig.oidc.name} unlinked.`)">Unlink</button>
      </template>
      <p v-else-if="oidcOtherAddress()" class="muted">
        To link your account, open Watchabulary at <a :href="`${authConfig.oidc.url}/account`">{{ authConfig.oidc.url }}</a>.
      </p>
      <template v-else>
        <p class="muted">Link your account to sign in with {{ authConfig.oidc.name }} and keep your learning progress.</p>
        <button type="button" @click="linkOidc">Link</button>
      </template>
    </section>
  </div>
</template>
