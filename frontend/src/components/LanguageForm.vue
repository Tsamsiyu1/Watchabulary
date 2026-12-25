<script setup lang="ts">
import { computed, ref } from "vue";

import { currentUser } from "../auth";
import { languageName, nativeLanguages, ownNames, type LearningLanguage, type NativeLanguage } from "../languages";
import {
  availableLanguages, choicesFor, hasLearningLanguage, languagesChosen, learningLanguage, nativeChosen, nativeLanguage, saveLanguages, setupDone,
} from "../settings";
import { setUiLanguage, t } from "../i18n";

/** Auswahl der eigenen Sprache und danach der Lernsprache. */
const props = defineProps<{ /** Beim ersten Mal ist noch nichts vorausgewählt */ first?: boolean }>();
const emit = defineEmits<{ saved: [] }>();

const known = !props.first || languagesChosen.value;
const native = ref<NativeLanguage | null>(nativeChosen.value ? nativeLanguage.value : null);
const learning = ref<LearningLanguage | null>(known && hasLearningLanguage.value ? learningLanguage.value : null);
const busy = ref(false);
const error = ref<string | null>(null);

const choices = computed(() => (native.value ? choicesFor(native.value) : []));
const saved = computed(() => (hasLearningLanguage.value ? learningLanguage.value : null));
const changed = computed(() => !known || !setupDone.value || native.value !== nativeLanguage.value || learning.value !== saved.value);
/** Ohne Auswahl reicht die eigene Sprache */
const complete = computed(() => Boolean(native.value && (learning.value || !choices.value.length)));

if (native.value) chooseNative(native.value);

function chooseNative(language: NativeLanguage) {
  native.value = language;
  if (learning.value && !choices.value.includes(learning.value)) learning.value = null;
  if (choices.value.length === 1) learning.value = choices.value[0];
}

/** Beim ersten Mal erscheint gleich alles in der gewählten Sprache, sonst erst nach dem Speichern */
function switchNative(language: NativeLanguage) {
  chooseNative(language);
  if (props.first) void setUiLanguage(language);
}

async function save() {
  if (!native.value || !complete.value) return;
  busy.value = true;
  error.value = null;
  try {
    await saveLanguages({ nativeLanguage: native.value, learningLanguage: learning.value });
    emit("saved");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <form class="language-form" @submit.prevent="save">
    <fieldset>
      <legend>{{ t("My language") }}</legend>
      <label v-for="language in nativeLanguages" :key="language" :class="['language-choice', { active: native === language }]">
        <input type="radio" name="native-language" :value="language" :checked="native === language" @change="switchNative(language)" />
        <strong :lang="language">{{ ownNames[language] }}</strong>
        <span v-if="ownNames[language] !== languageName(language)" class="muted">{{ languageName(language) }}</span>
      </label>
      <p class="muted hint">{{ t("Watchabulary, meanings and translated sentences appear in this language.") }}</p>
    </fieldset>
    <fieldset v-if="choices.length">
      <legend>{{ t("I want to learn") }}</legend>
      <label v-for="language in choices" :key="language" :class="['language-choice', { active: learning === language }]">
        <input v-model="learning" type="radio" name="learning-language" :value="language" />
        <strong :lang="language">{{ ownNames[language] }}</strong>
        <span v-if="ownNames[language] !== languageName(language)" class="muted">{{ languageName(language) }}</span>
      </label>
    </fieldset>
    <p v-else-if="native" class="muted hint">
      <template v-if="availableLanguages.length">{{ t("There is nothing to learn here with {language} as your language yet.", { language: languageName(native) }) }}</template>
      <template v-else-if="currentUser?.isAdmin">{{ t("You choose the language to learn after you have imported something.") }}</template>
      <template v-else>{{ t("There is nothing to learn here yet. You choose the language once an admin has imported something.") }}</template>
    </p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button type="submit" :class="{ primary: first }" :disabled="busy || !complete || !changed">
      {{ busy ? t("One moment …") : !first ? t("Save") : setupDone && (choices.length || !native) ? t("Start learning") : t("Continue") }}
    </button>
  </form>
</template>
