<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";

import { signUp } from "../auth";

const router = useRouter();

const username = ref("");
const password = ref("");
const passwordRepeat = ref("");
const busy = ref(false);
const error = ref<string | null>(null);

async function submit() {
  error.value = null;
  if (password.value !== passwordRepeat.value) {
    error.value = "The passwords do not match";
    return;
  }

  busy.value = true;
  try {
    // Das erste Konto wird auf dem Server zum Administrator
    await signUp(username.value, password.value);
    router.replace({ name: "home" });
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
      <h1>Welcome to Watchabulary</h1>
      <p class="muted hint">Create the admin account first. Watchabulary then downloads its dictionary (about 40 MB) and you are ready to go.</p>

      <label>
        Username
        <input v-model="username" autocomplete="username" minlength="3" maxlength="32" required />
      </label>
      <label>
        Password (at least 8 characters)
        <input v-model="password" type="password" autocomplete="new-password" minlength="8" required />
      </label>
      <label>
        Repeat password
        <input v-model="passwordRepeat" type="password" autocomplete="new-password" required />
      </label>

      <p v-if="error" class="error">{{ error }}</p>

      <button type="submit" class="primary" :disabled="busy">
        {{ busy ? "One moment …" : "Create admin account" }}
      </button>
    </form>
  </div>
</template>
