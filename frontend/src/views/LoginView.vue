<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";

import { authConfig, oidcError, oidcOtherAddress, signIn, signInWithJellyfin, signUp, startOidc } from "../auth";
import TextWith from "../components/TextWith.vue";
import { t } from "../i18n";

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
    error.value = t("The passwords do not match");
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
      <h1>{{ tab === "register" ? t("Create account") : t("Sign in") }}</h1>

      <template v-if="authConfig.passwordLogin">
        <div class="tabs">
          <button type="button" :class="{ active: tab === 'login' }" @click="select('login')">{{ t("Sign in") }}</button>
          <button v-if="authConfig.registration" type="button" :class="{ active: tab === 'register' }" @click="select('register')">
            {{ t("Register") }}
          </button>
          <button v-if="authConfig.jellyfin" type="button" :class="{ active: tab === 'jellyfin' }" @click="select('jellyfin')">
            {{ t("With Jellyfin") }}
          </button>
        </div>

        <p v-if="tab === 'jellyfin'" class="muted hint">
          <TextWith text="Sign in with your account from {bold}. A Watchabulary account is created automatically the first time."><template #bold><strong>{{ authConfig.jellyfin?.url }}</strong></template></TextWith>
        </p>

        <label>
          {{ tab === "jellyfin" ? t("Jellyfin username") : t("Username") }}
          <input v-model="username" autocomplete="username" required />
        </label>
        <label>
          {{ t("Password") }}
          <input
            v-model="password"
            type="password"
            :autocomplete="tab === 'register' ? 'new-password' : 'current-password'"
            required
          />
        </label>
        <label v-if="tab === 'register'">
          {{ t("Repeat password") }}
          <input v-model="passwordRepeat" type="password" autocomplete="new-password" required />
        </label>
      </template>

      <p v-if="error" class="error">{{ error }}</p>

      <button v-if="authConfig.passwordLogin" type="submit" class="primary" :disabled="busy">
        {{ busy ? t("One moment …") : tab === "register" ? t("Create account") : t("Sign in") }}
      </button>

      <template v-if="authConfig.oidc">
        <button type="button" :class="{ primary: !authConfig.passwordLogin }" :disabled="busy" @click="signInWithOidc">{{ t("Sign in with {name}", { name: authConfig.oidc.name }) }}</button>
        <p v-if="oidcOtherAddress()" class="muted hint">{{ t("This opens {url}, where you can sign in with {name}.", { url: authConfig.oidc.url ?? "", name: authConfig.oidc.name }) }}</p>
      </template>
    </form>
  </div>
</template>
