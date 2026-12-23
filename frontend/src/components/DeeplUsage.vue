<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { api, type DeeplUsage } from "../api/client";
import { formatDate, formatNumber, formatPercent, t } from "../i18n";

/** Verbrauch und Rest bei DeepL, passend zum Tarif des Schlüssels. */
const usage = ref<DeeplUsage | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);

/** Konto und, falls gesetzt, das eigene Limit des Schlüssels */
const quotas = computed(() => {
  if (!usage.value) return [];
  const { used, limit, key } = usage.value;
  return [{ label: t("Account"), used, limit }, ...(key ? [{ label: t("This API key"), ...key }] : [])].map((quota) => ({
    ...quota,
    share: quota.limit === null ? null : quota.limit ? Math.min(100, (quota.used / quota.limit) * 100) : 100,
  }));
});

/** Rundet nie auf 0 % oder 100 %, solange das nicht stimmt */
function percent(share: number) {
  if (share > 0 && share < 1) return t("less than 1%");
  return formatPercent(Math.floor(share));
}

const periodEnd = computed(() =>
  usage.value?.periodEnd ? formatDate(usage.value.periodEnd, { dateStyle: "long" }) : null,
);

async function load() {
  busy.value = true;
  error.value = null;
  try {
    usage.value = await api.deeplUsage();
  } catch (e) {
    usage.value = null;
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div class="deepl-usage">
    <div class="deepl-usage-head">
      <h3>{{ t("Current usage") }}</h3>
      <span v-if="usage" class="muted">{{ usage.plan === "free" ? t("Free plan") : t("Paid plan") }}</span>
      <button type="button" class="link" :disabled="busy" @click="load">{{ t("Refresh") }}</button>
    </div>
    <template v-if="usage">
      <div v-for="quota in quotas" :key="quota.label" class="deepl-quota">
        <p>
          <template v-if="quotas.length > 1">{{ quota.label }}: </template>
          <strong>{{ formatNumber(quota.used) }}</strong>
          <template v-if="quota.limit !== null && quota.share !== null"> {{ t("of {limit} characters used ({percent})", { limit: quota.limit, percent: percent(quota.share) }) }}</template>
          <template v-else> {{ t("characters used, no limit set") }}</template>
        </p>
        <progress v-if="quota.share !== null" :value="quota.share" max="100" :aria-label="t('{label}: DeepL characters used', { label: quota.label })" />
      </div>
      <p v-if="usage.left === 0" class="error">{{ t("The quota is used up. DeepL translates nothing more until it resets or you raise it.") }}</p>
      <p v-else-if="usage.left !== null || periodEnd" class="muted hint">
        <template v-if="usage.left !== null">{{ t("{left} characters left.", { left: usage.left }) }} </template>
        <template v-if="periodEnd">{{ t("This billing period ends on {periodEnd}.", { periodEnd }) }}</template>
      </p>
    </template>
    <p v-else-if="error" class="error" role="alert">{{ t("Could not load the usage: {error}", { error }) }}</p>
    <p v-else class="muted">{{ t("Loading …") }}</p>
  </div>
</template>
