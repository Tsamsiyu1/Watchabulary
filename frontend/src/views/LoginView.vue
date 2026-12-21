<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import { authConfig, setUser } from "../auth";

type Tab = "login" | "register" | "jellyfin";

const route = useRoute();
const router = useRouter();

const tab = ref<Tab>("login");
const username = ref("");
const password = ref("");
const passwordRepeat = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

function select(next: Tab) {
  tab.value = next;
  error.value = null;
}

async function submit() {
  error.value = null;
  if (tab.value === "register" && password.value !== passwordRepeat.value) {
    error.value = "Die Passwörter stimmen nicht überein";
    return;
  }

  busy.value = true;
  try {
    const action = { login: api.login, register: api.register, jellyfin: api.loginWithJellyfin }[tab.value];
    setUser(await action(username.value, password.value));
    const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "/";
    router.replace(redirect);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="auth">
    <form class="card auth-card" @submit.prevent="submit">
      <h1>{{ tab === "register" ? "Konto erstellen" : "Anmelden" }}</h1>

      <div class="tabs">
        <button type="button" :class="{ active: tab === 'login' }" @click="select('login')">Anmelden</button>
        <button v-if="authConfig.registration" type="button" :class="{ active: tab === 'register' }" @click="select('register')">
          Registrieren
        </button>
        <button v-if="authConfig.jellyfin" type="button" :class="{ active: tab === 'jellyfin' }" @click="select('jellyfin')">
          Mit Jellyfin
        </button>
      </div>

      <p v-if="tab === 'jellyfin'" class="muted hint">
        Melde dich mit deinem Konto von <strong>{{ authConfig.jellyfin?.url }}</strong> an. Beim ersten Mal wird
        automatisch ein Watchabulary-Konto angelegt.
      </p>

      <label>
        {{ tab === "jellyfin" ? "Jellyfin-Benutzername" : "Benutzername" }}
        <input v-model="username" autocomplete="username" required />
      </label>
      <label>
        Passwort
        <input
          v-model="password"
          type="password"
          :autocomplete="tab === 'register' ? 'new-password' : 'current-password'"
          required
        />
      </label>
      <label v-if="tab === 'register'">
        Passwort wiederholen
        <input v-model="passwordRepeat" type="password" autocomplete="new-password" required />
      </label>

      <p v-if="error" class="error">{{ error }}</p>

      <button type="submit" class="primary" :disabled="busy">
        {{ busy ? "Einen Moment …" : tab === "register" ? "Konto erstellen" : "Anmelden" }}
      </button>
    </form>
  </div>
</template>
