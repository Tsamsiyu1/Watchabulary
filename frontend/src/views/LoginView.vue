<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import { authConfig, oidcError, oidcOtherAddress, signIn, signInWithJellyfin, signUp, startOidc } from "../auth";

type Tab = "login" | "register" | "jellyfin";

const route = useRoute();
const router = useRouter();

const tab = ref<Tab>("login");
const username = ref("");
const password = ref("");
const passwordRepeat = ref("");
const busy = ref(false);
const error = ref<string | null>(oidcError(route.query.error));

const redirectTarget = () => {
  const { redirect } = route.query;
  return typeof redirect === "string" && /^\/(?![/\\])/.test(redirect) ? redirect : "/";
};

async function signInWithOidc() {
  error.value = null;
  busy.value = true;
  const redirect = redirectTarget();
  const other = oidcOtherAddress();
  if (other) {
    window.location.assign(`${other}/login?${new URLSearchParams({ redirect })}`);
    return;
  }
  try {
    await startOidc("sign-in", redirect, `/login?${new URLSearchParams({ redirect })}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    busy.value = false;
  }
}

function select(next: Tab) {
  tab.value = next;
  error.value = null;
}

async function submit() {
  error.value = null;
  if (tab.value === "register" && password.value !== passwordRepeat.value) {
    error.value = "The passwords do not match";
    return;
  }

  busy.value = true;
  try {
    const action = { login: signIn, register: signUp, jellyfin: signInWithJellyfin }[tab.value];
    await action(username.value, password.value);
    router.replace(redirectTarget());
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
      <h1>{{ tab === "register" ? "Create account" : "Sign in" }}</h1>

      <template v-if="authConfig.passwordLogin">
        <div class="tabs">
          <button type="button" :class="{ active: tab === 'login' }" @click="select('login')">Sign in</button>
          <button v-if="authConfig.registration" type="button" :class="{ active: tab === 'register' }" @click="select('register')">
            Register
          </button>
          <button v-if="authConfig.jellyfin" type="button" :class="{ active: tab === 'jellyfin' }" @click="select('jellyfin')">
            With Jellyfin
          </button>
        </div>

        <p v-if="tab === 'jellyfin'" class="muted hint">
          Sign in with your account from <strong>{{ authConfig.jellyfin?.url }}</strong>. A Watchabulary account is
          created automatically the first time.
        </p>

        <label>
          {{ tab === "jellyfin" ? "Jellyfin username" : "Username" }}
          <input v-model="username" autocomplete="username" required />
        </label>
        <label>
          Password
          <input
            v-model="password"
            type="password"
            :autocomplete="tab === 'register' ? 'new-password' : 'current-password'"
            required
          />
        </label>
        <label v-if="tab === 'register'">
          Repeat password
          <input v-model="passwordRepeat" type="password" autocomplete="new-password" required />
        </label>
      </template>

      <p v-if="error" class="error">{{ error }}</p>

      <button v-if="authConfig.passwordLogin" type="submit" class="primary" :disabled="busy">
        {{ busy ? "One moment …" : tab === "register" ? "Create account" : "Sign in" }}
      </button>

      <template v-if="authConfig.oidc">
        <button type="button" :class="{ primary: !authConfig.passwordLogin }" :disabled="busy" @click="signInWithOidc">Sign in with {{ authConfig.oidc.name }}</button>
        <p v-if="oidcOtherAddress()" class="muted hint">This opens {{ authConfig.oidc.url }}, where you can sign in with {{ authConfig.oidc.name }}.</p>
      </template>
    </form>
  </div>
</template>
