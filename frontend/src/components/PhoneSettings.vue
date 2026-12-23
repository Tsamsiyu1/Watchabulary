<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { isInstalled } from "../install";
import { loadReminder, reminder, reminderProblem, saveReminder, testReminder, turnOffReminder } from "../reminder";
import InstallSteps from "./InstallSteps.vue";
import { t } from "../i18n";

const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);

const problem = computed(reminderProblem);
const time = ref("18:00");
watch(reminder, (value) => value && (time.value = value.time), { immediate: true });

async function run(action: () => Promise<void>, success?: string) {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    await action();
    message.value = success ?? null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function sendTest() {
  try {
    await testReminder();
  } catch (e) {
    // Vielleicht hat der Server das Gerät gerade entfernt
    await loadReminder().catch(() => {});
    throw e;
  }
}

run(loadReminder);
</script>

<template>
  <section class="card phone-settings">
    <h2>{{ t("Phone app and reminders") }}</h2>

    <template v-if="!isInstalled">
      <p class="muted">{{ t("Put Watchabulary on your home screen to open it like an app.") }}</p>
      <InstallSteps />
    </template>

    <h3>{{ t("Daily reminder") }}</h3>
    <p v-if="problem" class="muted">{{ problem }}</p>
    <template v-else>
      <p class="muted">{{ t("A notification on this device when cards are due. Without due cards it stays quiet.") }}</p>
      <p v-if="message" class="success">{{ message }}</p>
      <p v-if="error" class="error">{{ error }}</p>
      <form class="stack" @submit.prevent="run(() => saveReminder(time), t('Reminder saved.'))">
        <label>
          {{ t("Remind me at") }}
          <input v-model="time" type="time" required />
        </label>
        <div class="reminder-actions">
          <button type="submit" :disabled="busy">{{ reminder ? t("Save") : t("Turn on") }}</button>
          <template v-if="reminder">
            <button type="button" :disabled="busy" @click="run(sendTest, t('Test notification sent.'))">{{ t("Send a test") }}</button>
            <button type="button" :disabled="busy" @click="run(turnOffReminder, t('Reminder turned off.'))">{{ t("Turn off") }}</button>
          </template>
        </div>
      </form>
    </template>
  </section>
</template>
