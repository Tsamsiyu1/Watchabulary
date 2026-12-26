<script setup lang="ts">
import { computed, ref, toRaw, watch } from "vue";

import { isAndroid, isInstalled } from "../install";
import { defaultSettings, loadReminder, reminder, reminderProblem, saveReminder, testReminder, turnOffReminder } from "../reminder";
import InstallSteps from "./InstallSteps.vue";
import { t } from "../i18n";

const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);

const problem = computed(reminderProblem);
const form = ref(defaultSettings());
watch(reminder, (value) => value && (form.value = structuredClone(toRaw(value.settings))), { immediate: true });

const snoozeChoices = [15, 30, 60, 120, 180];
const duration = (minutes: number) => (minutes < 60 ? t("{n} minute|{n} minutes", { n: minutes }) : t("{n} hour|{n} hours", { n: minutes / 60 }));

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

    <h3>{{ t("Notifications") }}</h3>
    <p v-if="problem" class="muted">{{ problem }}</p>
    <template v-else>
      <p class="muted">{{ t("Choose what this device tells you about. Reminders only come when cards are due.") }}</p>
      <p v-if="message" class="success">{{ message }}</p>
      <p v-if="error" class="error">{{ error }}</p>
      <form class="stack" @submit.prevent="run(() => saveReminder(toRaw(form)), t('Notifications saved.'))">
        <div class="notice">
          <label class="check"><input v-model="form.daily.on" type="checkbox" /> {{ t("Daily reminder") }}</label>
          <label v-if="form.daily.on" class="notice-value">{{ t("Time") }} <input v-model="form.daily.time" type="time" required /></label>
        </div>
        <div class="notice">
          <label class="check"><input v-model="form.evening.on" type="checkbox" /> {{ t("Second reminder in the evening") }}</label>
          <p class="muted hint">{{ t("Only if you have not learned anything that day.") }}</p>
          <label v-if="form.evening.on" class="notice-value">{{ t("Time") }} <input v-model="form.evening.time" type="time" required /></label>
        </div>
        <div class="notice">
          <label class="check"><input v-model="form.threshold.on" type="checkbox" /> {{ t("Too many reviews") }}</label>
          <p class="muted hint">{{ t("As soon as more words than this are due. It comes again once you have caught up in between, or the next day.") }}</p>
          <label v-if="form.threshold.on" class="notice-value">
            {{ t("More than") }} <input v-model.number="form.threshold.count" type="number" min="1" max="9999" step="1" required />
          </label>
        </div>
        <div class="notice">
          <label class="check"><input v-model="form.episodes.on" type="checkbox" /> {{ t("New episodes") }}</label>
          <p class="muted hint">{{ t("When a new episode of a series you are learning is ready.") }}</p>
        </div>
        <div class="notice">
          <label class="check"><input v-model="form.snooze.on" type="checkbox" /> {{ t("“Remind me later” button") }}</label>
          <label v-if="form.snooze.on" class="notice-value">
            {{ t("Again after") }}
            <select v-model.number="form.snooze.minutes">
              <option v-for="minutes in snoozeChoices" :key="minutes" :value="minutes">{{ duration(minutes) }}</option>
            </select>
          </label>
        </div>
        <div class="notice">
          <label class="check"><input v-model="form.quiet.on" type="checkbox" /> {{ t("Quiet hours") }}</label>
          <p class="muted hint">{{ t("“Too many reviews” and “New episodes” wait until they are over.") }}</p>
          <div v-if="form.quiet.on" class="notice-values">
            <label class="notice-value">{{ t("From") }} <input v-model="form.quiet.from" type="time" required /></label>
            <label class="notice-value">{{ t("Until") }} <input v-model="form.quiet.until" type="time" required /></label>
          </div>
        </div>
        <div class="reminder-actions">
          <button type="submit" :disabled="busy">{{ reminder ? t("Save") : t("Turn on") }}</button>
          <template v-if="reminder">
            <button type="button" :disabled="busy" @click="run(sendTest, t('Test notification sent.'))">{{ t("Send a test") }}</button>
            <button type="button" :disabled="busy" @click="run(turnOffReminder, t('Notifications turned off.'))">{{ t("Turn all off") }}</button>
          </template>
        </div>
      </form>
      <details v-if="isAndroid">
        <summary>{{ t("Do notifications show the icon of the browser?") }}</summary>
        <p class="muted">
          {{ t("Then Watchabulary is open in the browser or only a shortcut. Remove its icon from the home screen, open the page in Chrome and choose “Add to Home screen” → “Install” in the menu, not “Create shortcut”. Then open the app from there and allow notifications.") }}
        </p>
      </details>
    </template>
  </section>
</template>
