<script setup lang="ts">
import { ref, watch } from "vue";

import { newCardsPerDay, saveNewCardsPerDay } from "../settings";

import { authConfig, currentUser, linkJellyfin, savePassword as save, unlinkJellyfin, type User } from "../auth";

const message = ref<string | null>(null);
const error = ref<string | null>(null);

const currentPassword = ref("");
const newPassword = ref("");
const jfUsername = ref("");
const jfPassword = ref("");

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
    hadPassword ? "Password changed." : "Password set. You can now sign in without Jellyfin, too.",
  );
  currentPassword.value = "";
  newPassword.value = "";
}

const newPerDay = ref(newCardsPerDay.value);
watch(newCardsPerDay, (value) => (newPerDay.value = value));

async function saveTrainer() {
  message.value = null;
  error.value = null;
  try {
    await saveNewCardsPerDay(Number(newPerDay.value));
    message.value = "Setting saved.";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function link() {
  await run(() => linkJellyfin(jfUsername.value, jfPassword.value), "Jellyfin account linked.");
  jfPassword.value = "";
}

async function unlink() {
  await run(() => unlinkJellyfin(), "Jellyfin account unlinked.");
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

    <section class="card">
      <h2>{{ currentUser.hasPassword ? "Change password" : "Set password" }}</h2>
      <p v-if="!currentUser.hasPassword" class="muted">
        Your account only uses Jellyfin so far. With your own password you can also sign in without Jellyfin.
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
        <button type="submit">Save</button>
      </form>
    </section>

    <section v-if="authConfig.jellyfin" class="card">
      <h2>Jellyfin</h2>
      <template v-if="currentUser.jellyfinLinked">
        <p>Your account is linked to <strong>{{ authConfig.jellyfin.url }}</strong>. You can also sign in with Jellyfin.</p>
        <button type="button" @click="unlink">Unlink</button>
      </template>
      <template v-else>
        <p class="muted">
          Optional: link your account to {{ authConfig.jellyfin.url }} to sign in with Jellyfin and watch the
          scene for every word.
        </p>
        <form class="stack" @submit.prevent="link">
          <label>
            Jellyfin username
            <input v-model="jfUsername" autocomplete="off" required />
          </label>
          <label>
            Jellyfin password
            <input v-model="jfPassword" type="password" autocomplete="off" />
          </label>
          <button type="submit">Link</button>
        </form>
      </template>
    </section>
  </div>
</template>
