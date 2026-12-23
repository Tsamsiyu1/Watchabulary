<script setup lang="ts">
import { computed, reactive, ref } from "vue";

import { allowedByRules, agesWith, isAllowed, libraryName, libraryTypes } from "../access";
import { countLabel, type Access, type AdminTitle } from "../api/client";
import { languageNames } from "../languages";

/** Was ein Nutzer oder ein neues Konto sehen darf */
const props = defineProps<{ access: Access; titles: AdminTitle[]; busy: boolean }>();
const emit = defineEmits<{ save: [access: Access] }>();

const libraries = libraryTypes(props.titles, props.access);
const form = reactive({
  all: props.access.libraries === null,
  libraries: props.access.libraries ?? [...libraries],
  maxAge: props.access.maxAge,
  allowUnrated: props.access.allowUnrated,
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
      <legend>Libraries</legend>
      <label class="check">
        <input v-model="form.all" type="checkbox" />
        All libraries
      </label>
      <div v-if="!form.all" class="access-libraries">
        <label v-for="type in libraries" :key="type" class="check">
          <input v-model="form.libraries" type="checkbox" :value="type" />
          {{ libraryName(type) }}
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>Age rating</legend>
      <label>
        Highest age rating
        <select v-model="form.maxAge">
          <option :value="null">No limit</option>
          <option v-for="age in ages" :key="age" :value="age">{{ age }}</option>
        </select>
      </label>
      <label v-if="form.maxAge !== null" class="check">
        <input v-model="form.allowUnrated" type="checkbox" />
        Also show titles without an age rating
      </label>
    </fieldset>

    <fieldset v-if="titles.length">
      <legend>Single titles</legend>
      <p class="muted hint">“Always” and “Never” override the library and the age rating.</p>
      <input v-if="titles.length > 8" v-model="search" type="search" placeholder="Search titles" aria-label="Search titles" @keydown.enter.prevent />
      <ul class="access-titles">
        <li v-for="title in found" :key="title.id" :class="{ hidden: !isAllowed(access, title) }">
          <span class="access-title">
            {{ title.title }}
            <small class="muted">{{ mixed ? `${languageNames[title.language]} · ` : "" }}{{ libraryName(title.type) }} · {{ title.ageRating === null ? "not rated" : `age ${title.ageRating}` }}</small>
          </span>
          <select :value="choiceOf(title)" :aria-label="`Access to ${title.title}`" @change="choose(title, $event)">
            <option value="rules">{{ allowedByRules(access, title) ? "By rules: visible" : "By rules: hidden" }}</option>
            <option value="always">Always</option>
            <option value="never">Never</option>
          </select>
        </li>
      </ul>
      <p v-if="found.length === 0" class="muted">No title found.</p>
    </fieldset>

    <p class="muted access-summary" role="status">Shows {{ visible }} of {{ countLabel(titles.length, "title") }}.</p>
    <button type="submit" class="primary" :disabled="busy">Save access</button>
  </form>
</template>
