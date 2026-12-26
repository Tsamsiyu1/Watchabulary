<script setup lang="ts">
import { computed, reactive, ref } from "vue";

import { allowedByRules, agesWith, isAllowed } from "../access";
import { countLabel, type Access, type AdminTitle, type LibraryRef } from "../api/client";
import { languageName } from "../languages";
import { libraryName } from "../libraries";
import { t } from "../i18n";

/** Was ein Nutzer oder ein neues Konto sehen und tun darf */
const props = defineProps<{ access: Access; titles: AdminTitle[]; libraries: LibraryRef[]; busy: boolean }>();
const emit = defineEmits<{ save: [access: Access] }>();

const form = reactive({
  all: props.access.libraries === null,
  libraries: props.access.libraries ?? props.libraries.map(({ id }) => id),
  maxAge: props.access.maxAge,
  allowUnrated: props.access.allowUnrated,
  watchVideos: props.access.watchVideos,
  exportMedia: props.access.exportMedia,
});
const ages = agesWith(props.access.maxAge);
/** Ausnahmen: Titel → immer (true) oder nie (false) */
const exceptions = reactive(new Map(props.access.titles.map((title) => [title.mediaId, title.allowed])));
const search = ref("");

const access = computed<Access>(() => ({
  libraries: form.all ? null : form.libraries,
  maxAge: form.maxAge,
  allowUnrated: form.allowUnrated,
  titles: [...exceptions].map(([mediaId, allowed]) => ({ mediaId, allowed })),
  watchVideos: form.watchVideos,
  exportMedia: form.exportMedia,
}));
const found = computed(() => {
  const wanted = search.value.trim().toLowerCase();
  return props.titles.filter((title) => title.title.toLowerCase().includes(wanted));
});
/** Die Sprache steht nur dabei, wenn es mehrere gibt */
const mixed = computed(() => new Set(props.titles.map((title) => title.language)).size > 1);
const visible = computed(() => props.titles.filter((title) => isAllowed(access.value, title)).length);

const choiceOf = (title: AdminTitle) => (exceptions.has(title.id) ? (exceptions.get(title.id) ? "always" : "never") : "rules");
function choose(title: AdminTitle, event: Event) {
  const { value } = event.target as HTMLSelectElement;
  if (value === "rules") exceptions.delete(title.id);
  else exceptions.set(title.id, value === "always");
}
</script>

<template>
  <form class="stack access-editor" @submit.prevent="emit('save', access)">
    <fieldset>
      <legend>{{ t("Permissions") }}</legend>
      <label class="check">
        <input v-model="form.watchVideos" type="checkbox" />
        {{ t("Watch whole episodes and movies") }}
      </label>
      <label class="check">
        <input v-model="form.exportMedia" type="checkbox" />
        {{ t("Export to Anki with sound and images") }}
      </label>
      <p class="muted hint">{{ t("Scenes and the Anki export without sound and images are always available.") }}</p>
    </fieldset>

    <fieldset>
      <legend>{{ t("Libraries") }}</legend>
      <label class="check">
        <input v-model="form.all" type="checkbox" />
        {{ t("All libraries") }}
      </label>
      <div v-if="!form.all" class="access-libraries">
        <label v-for="library in libraries" :key="library.id" class="check">
          <input v-model="form.libraries" type="checkbox" :value="library.id" />
          {{ libraryName(library) }}
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ t("Age rating") }}</legend>
      <label>
        {{ t("Highest age rating") }}
        <select v-model="form.maxAge">
          <option :value="null">{{ t("No limit") }}</option>
          <option v-for="age in ages" :key="age" :value="age">{{ age }}</option>
        </select>
      </label>
      <label v-if="form.maxAge !== null" class="check">
        <input v-model="form.allowUnrated" type="checkbox" />
        {{ t("Also show titles without an age rating") }}
      </label>
    </fieldset>

    <fieldset v-if="titles.length">
      <legend>{{ t("Single titles") }}</legend>
      <p class="muted hint">{{ t("“Always” and “Never” override the library and the age rating.") }}</p>
      <input v-if="titles.length > 8" v-model="search" type="search" :placeholder="t('Search titles')" :aria-label="t('Search titles')" @keydown.enter.prevent />
      <ul class="access-titles">
        <li v-for="title in found" :key="title.id" :class="{ hidden: !isAllowed(access, title) }">
          <span class="access-title">
            {{ title.title }}
            <small class="muted">{{ mixed ? `${languageName(title.language)} · ` : "" }}{{ libraryName(title.library) }} · {{ title.ageRating === null ? t("not rated") : t("age {age}", { age: title.ageRating }) }}</small>
          </span>
          <select :value="choiceOf(title)" :aria-label="t('Access to {title}', { title: title.title })" @change="choose(title, $event)">
            <option value="rules">{{ allowedByRules(access, title) ? t("By rules: visible") : t("By rules: hidden") }}</option>
            <option value="always">{{ t("Always") }}</option>
            <option value="never">{{ t("Never") }}</option>
          </select>
        </li>
      </ul>
      <p v-if="found.length === 0" class="muted">{{ t("No title found.") }}</p>
    </fieldset>

    <p class="muted access-summary" role="status">{{ t("Shows {visible} of {n} title.|Shows {visible} of {n} titles.", { visible, n: titles.length }) }}</p>
    <button type="submit" class="primary" :disabled="busy">{{ t("Save access") }}</button>
  </form>
</template>
