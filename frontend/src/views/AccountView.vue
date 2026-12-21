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
    hadPassword ? "Passwort geändert." : "Passwort festgelegt. Du kannst dich jetzt auch ohne Jellyfin anmelden.",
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
    message.value = "Einstellung gespeichert.";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function link() {
  await run(() => linkJellyfin(jfUsername.value, jfPassword.value), "Jellyfin-Konto verknüpft.");
  jfPassword.value = "";
}

async function unlink() {
  await run(() => unlinkJellyfin(), "Jellyfin-Verknüpfung entfernt.");
}
</script>

<template>
  <div v-if="currentUser" class="account">
    <RouterLink to="/" class="muted back">← Bibliothek</RouterLink>
    <h1>Konto</h1>
    <p class="muted">
      Angemeldet als <strong>{{ currentUser.displayName }}</strong>
      <template v-if="currentUser.displayName.toLowerCase() !== currentUser.username"> ({{ currentUser.username }})</template>
    </p>

    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>

    <section class="card">
      <h2>{{ currentUser.hasPassword ? "Passwort ändern" : "Passwort festlegen" }}</h2>
      <p v-if="!currentUser.hasPassword" class="muted">
        Dein Konto nutzt bisher nur Jellyfin. Mit einem eigenen Passwort kannst du dich auch ohne Jellyfin anmelden.
      </p>
      <form class="stack" @submit.prevent="savePassword">
        <label v-if="currentUser.hasPassword">
          Aktuelles Passwort
          <input v-model="currentPassword" type="password" autocomplete="current-password" required />
        </label>
        <label>
          Neues Passwort (mindestens 8 Zeichen)
          <input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <button type="submit">Speichern</button>
      </form>
    </section>

    <section class="card">
      <h2>Vokabeltrainer</h2>
      <p class="muted">Wie viele neue Wörter pro Tag dazukommen. Fällige Wiederholungen kommen immer.</p>
      <form class="stack" @submit.prevent="saveTrainer">
        <label>
          Neue Karten pro Tag
          <input v-model.number="newPerDay" type="number" min="0" max="500" required />
        </label>
        <button type="submit">Speichern</button>
      </form>
    </section>

    <section v-if="authConfig.jellyfin" class="card">
      <h2>Jellyfin</h2>
      <template v-if="currentUser.jellyfinLinked">
        <p>Dein Konto ist mit <strong>{{ authConfig.jellyfin.url }}</strong> verknüpft. Du kannst dich auch mit Jellyfin anmelden.</p>
        <button type="button" @click="unlink">Verknüpfung entfernen</button>
      </template>
      <template v-else>
        <p class="muted">
          Optional: Verknüpfe dein Konto mit {{ authConfig.jellyfin.url }}, um dich mit Jellyfin anzumelden und später
          Folgen direkt aus deiner Bibliothek zu laden.
        </p>
        <form class="stack" @submit.prevent="link">
          <label>
            Jellyfin-Benutzername
            <input v-model="jfUsername" autocomplete="off" required />
          </label>
          <label>
            Jellyfin-Passwort
            <input v-model="jfPassword" type="password" autocomplete="off" />
          </label>
          <button type="submit">Verknüpfen</button>
        </form>
      </template>
    </section>
  </div>
</template>
