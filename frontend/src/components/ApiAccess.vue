<script setup lang="ts">
import { ref } from "vue";

import { api } from "../api/client";
import TextWith from "./TextWith.vue";
import { formatDate, t } from "../i18n";

/** Persönliches API-Token: aus, bis der Nutzer es einschaltet. Zu sehen ist es nur direkt nach dem Erzeugen. */
const createdAt = ref<string | null>(null);
const token = ref<string | null>(null);
const loaded = ref(false);
const busy = ref(false);
const copied = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const address = `${location.origin}/api/v1/stats`;

async function run(action: () => Promise<void>) {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    await action();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

const load = () =>
  run(async () => {
    createdAt.value = (await api.getApiToken()).token?.createdAt ?? null;
    loaded.value = true;
  });

const create = () =>
  run(async () => {
    const created = await api.createApiToken();
    token.value = created.token;
    createdAt.value = created.createdAt;
    copied.value = false;
  });

const turnOff = () =>
  run(async () => {
    await api.deleteApiToken();
    token.value = null;
    createdAt.value = null;
    message.value = t("API access is off. The token no longer works.");
  });

async function copy(event: Event) {
  const input = (event.currentTarget as HTMLElement).parentElement!.querySelector("input")!;
  input.select();
  // Ohne HTTPS gibt es navigator.clipboard nicht, deshalb zuerst der alte Weg über die Auswahl
  if (document.execCommand("copy")) copied.value = true;
  else copied.value = (await navigator.clipboard?.writeText(input.value).then(() => true, () => false)) ?? false;
}

load();
</script>

<template>
  <section class="card">
    <h2>{{ t("API access") }}</h2>
    <p class="muted">
      {{ t("Lets other programs, such as Home Assistant, read your current numbers: due cards, today's reviews, known words and your streak. The token cannot change anything and only works for your account.") }}
    </p>
    <p v-if="message" class="success">{{ message }}</p>
    <p v-if="error" class="error">{{ error }}</p>

    <div v-if="loaded" class="stack">
      <template v-if="createdAt">
        <template v-if="token">
          <label>
            {{ t("Your token") }}
            <span class="api-token">
              <input :value="token" readonly autocomplete="off" spellcheck="false" @focus="($event.target as HTMLInputElement).select()" />
              <button type="button" @click="copy">{{ copied ? t("Copied") : t("Copy") }}</button>
            </span>
          </label>
          <p class="muted">{{ t("Copy it now, it is not shown again.") }}</p>
        </template>
        <p v-else>
          {{ t("On, token created on {date}. If you no longer have it, generate a new one.", { date: formatDate(createdAt, { dateStyle: "long" }) }) }}
        </p>
        <p class="muted api-request">
          <TextWith text="Address: {code}"><template #code><code>{{ address }}</code></template></TextWith><br />
          <TextWith text="Header: {code}"><template #code><code>Authorization: Bearer {{ token ? token.slice(0, 6) + "…" : t("your token") }}</code></template></TextWith>
        </p>
        <div class="reminder-actions">
          <button type="button" :disabled="busy" @click="create">{{ t("Generate new token") }}</button>
          <button type="button" :disabled="busy" @click="turnOff">{{ t("Turn off") }}</button>
        </div>
        <p class="muted">{{ t("With a new token the old one stops working at once.") }}</p>
      </template>
      <button v-else type="button" :disabled="busy" @click="create">{{ t("Turn on") }}</button>
    </div>
  </section>
</template>
