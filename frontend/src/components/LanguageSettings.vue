<script setup lang="ts">
import { countLabel, type AdminTitle } from "../api/client";
import { languageName, learningLanguages, type LearningLanguage } from "../languages";
import { t } from "../i18n";

/** Welche Sprachen man auf diesem Server lernen kann. Leere bleiben für Nutzer verborgen, bis etwas importiert ist. */
const props = defineProps<{ active: LearningLanguage[]; titles: AdminTitle[]; busy: boolean }>();
const emit = defineEmits<{ save: [active: LearningLanguage[]] }>();

const titleCount = (language: LearningLanguage) => props.titles.filter((title) => title.language === language).length;
const isLast = (language: LearningLanguage) => props.active.length === 1 && props.active[0] === language;

function toggle(language: LearningLanguage, event: Event) {
  const input = event.target as HTMLInputElement;
  const next = learningLanguages.filter((entry) => (entry === language ? input.checked : props.active.includes(entry)));
  // Der Haken folgt erst dem gespeicherten Stand
  input.checked = props.active.includes(language);
  emit("save", next);
}
</script>

<template>
  <section class="card">
    <h2>{{ t("Languages to learn") }}</h2>
    <p class="muted">{{ t("Users can choose an active language as soon as something is imported in it.") }}</p>
    <div class="stack">
      <label v-for="language in learningLanguages" :key="language" class="check">
        <input type="checkbox" :checked="active.includes(language)" :disabled="busy || isLast(language)" @change="toggle(language, $event)" />
        <span>
          {{ languageName(language) }}
          <span class="muted">· {{ titleCount(language) ? countLabel(titleCount(language), "title") : active.includes(language) ? t("nothing imported yet, hidden from users") : t("nothing imported yet") }}</span>
        </span>
      </label>
    </div>
    <p class="muted hint">
      {{ t("At least one language stays active. If you turn one off, nobody sees its titles and words anymore, and people learning it choose again. Titles and learning progress are kept and come back when you turn it on.") }}
    </p>
  </section>
</template>
