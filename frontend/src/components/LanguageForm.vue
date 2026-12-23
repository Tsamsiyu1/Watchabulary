<script setup lang="ts">
import { computed, ref } from "vue";

import { canLearn, languageNames, learningLanguages, nativeLanguages, ownNames, type LearningLanguage, type NativeLanguage } from "../languages";
import { languagesChosen, learningLanguage, nativeLanguage, saveLanguages } from "../settings";

/** Auswahl der eigenen Sprache und danach der Lernsprache. */
const props = defineProps<{ /** Beim ersten Mal ist noch nichts vorausgewählt */ first?: boolean }>();
const emit = defineEmits<{ saved: [] }>();

const known = !props.first || languagesChosen.value;
const native = ref<NativeLanguage | null>(known ? nativeLanguage.value : null);
const learning = ref<LearningLanguage | null>(known ? learningLanguage.value : null);
const busy = ref(false);
const error = ref<string | null>(null);

const choices = computed(() => learningLanguages.filter((language) => native.value && canLearn(native.value, language)));
const changed = computed(() => !known || native.value !== nativeLanguage.value || learning.value !== learningLanguage.value);

function chooseNative(language: NativeLanguage) {
  native.value = language;
  if (learning.value && !canLearn(language, learning.value)) learning.value = null;
}

async function save() {
  if (!native.value || !learning.value) return;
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
      <legend>My language</legend>
      <label v-for="language in nativeLanguages" :key="language" :class="['language-choice', { active: native === language }]">
        <input type="radio" name="native-language" :value="language" :checked="native === language" @change="chooseNative(language)" />
        <strong :lang="language">{{ ownNames[language] }}</strong>
        <span v-if="ownNames[language] !== languageNames[language]" class="muted">{{ languageNames[language] }}</span>
      </label>
      <p class="muted hint">Meanings and translated sentences appear in this language.</p>
    </fieldset>
    <fieldset v-if="native">
      <legend>I want to learn</legend>
      <label v-for="language in choices" :key="language" :class="['language-choice', { active: learning === language }]">
        <input v-model="learning" type="radio" name="learning-language" :value="language" />
        <strong :lang="language">{{ ownNames[language] }}</strong>
        <span v-if="ownNames[language] !== languageNames[language]" class="muted">{{ languageNames[language] }}</span>
      </label>
    </fieldset>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <button type="submit" :class="{ primary: first }" :disabled="busy || !native || !learning || !changed">
      {{ busy ? "One moment …" : first ? "Start learning" : "Save" }}
    </button>
  </form>
</template>
