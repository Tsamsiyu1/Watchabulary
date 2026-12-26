<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";

import { api, type Access, type AdminLibrary, type AdminTitle, type ServerSettings } from "../api/client";
import { loadConfig } from "../auth";
import type { LearningLanguage } from "../languages";
import { adminLanguage, refreshLanguages } from "../settings";
import AccessEditor from "../components/AccessEditor.vue";
import AgeRatings from "../components/AgeRatings.vue";
import { connectionTabs, type ConnectionTab } from "../connections";
import ConnectionSettings from "../components/ConnectionSettings.vue";
import DictionarySection from "../components/DictionarySection.vue";
import ImportSection from "../components/ImportSection.vue";
import LanguageSettings from "../components/LanguageSettings.vue";
import LibraryManager from "../components/LibraryManager.vue";
import ServerStatistics from "../components/ServerStatistics.vue";
import UserManager from "../components/UserManager.vue";
import WordManager from "../components/WordManager.vue";
import { userTabs, type UserTab } from "../users";
import { t, type MessageKey } from "../i18n";

type Section = "statistics" | "import" | "libraries" | "words" | "languages" | "dictionary" | "users" | "ratings" | "connections";
const props = withDefaults(defineProps<{ section: Section; tab?: ConnectionTab; userTab?: UserTab }>(), { tab: "media", userTab: "accounts" });
const sections: { id: Section; label: MessageKey }[] = [
  { id: "statistics", label: "Statistics" },
  { id: "import", label: "Import##section" },
  { id: "libraries", label: "Libraries" },
  { id: "words", label: "Words" },
  { id: "languages", label: "Languages" },
  { id: "dictionary", label: "Dictionary" },
  { id: "users", label: "Users" },
  { id: "ratings", label: "Age ratings" },
  { id: "connections", label: "Connections" },
];

/** Bereiche mit Unterpunkten. Ihre Route heißt wie der Bereich, der Unterpunkt steht in `tab`. */
const subsections: Partial<Record<Section, readonly { id: string; label: MessageKey }[]>> = { users: userTabs, connections: connectionTabs };
const openTab = computed(() => (props.section === "users" ? props.userTab : props.tab));

const settings = ref<ServerSettings | null>(null);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
/** Wörter ohne Bedeutung, als Hinweis in der Navigation */
const openWords = ref(0);

/** Zugriff neuer Konten und die Titel zur Auswahl */
const titles = ref<AdminTitle[]>([]);
const libraries = ref<AdminLibrary[]>([]);
const defaultAccess = ref<Access | null>(null);
const isLocked = (key: string) => settings.value?.locked.includes(key) ?? false;

/** Führt eine Aktion aus und zeigt Erfolg oder Fehler oben auf der Seite. */
async function run(action: () => Promise<unknown>, success?: string): Promise<boolean> {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    await action();
    message.value = success ?? null;
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    window.scrollTo({ top: 0, behavior: "smooth" });
    return false;
  } finally {
    busy.value = false;
  }
}

const save = (patch: Parameters<typeof api.saveServerSettings>[0], success: string) =>
  run(async () => {
    settings.value = await api.saveServerSettings(patch);
    await loadConfig();
  }, success);

async function saveRegistration(event: Event) {
  const input = event.target as HTMLInputElement;
  const allow = input.checked;
  const saved = await save({ allowRegistration: allow }, allow ? t("Registration is open.") : t("Registration is closed."));
  if (!saved) input.checked = settings.value?.allowRegistration ?? !allow;
}

async function saveActiveLanguages(active: LearningLanguage[]) {
  if (!(await save({ activeLanguages: active }, t("Languages saved.")))) return;
  // Gilt auch für die eigene Auswahl
  await refreshLanguages().catch(() => {});
  await loadOpenWords();
}

const saveDefaultAccess = (access: Access) =>
  run(async () => {
    defaultAccess.value = await api.saveDefaultAccess(access);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, t("Access for new users saved. Existing accounts keep theirs."));

const loadAccess = async () => {
  [titles.value, libraries.value, defaultAccess.value] = await Promise.all([api.listTitles(), api.listLibraries(), api.defaultAccess()]);
};

// Meldungen gehören zum verlassenen Bereich
watch(
  () => [props.section, props.tab, props.userTab],
  () => {
    message.value = null;
    error.value = null;
    // Inzwischen kann etwas importiert worden sein oder eine andere Altersfreigabe haben
    if (props.section === "languages" || (props.section === "users" && props.userTab === "new")) run(loadAccess);
    // Import und Wörterbuch ändern die Zahl, die Wörterseite meldet sie selbst
    if (props.section !== "words") loadOpenWords();
  },
);

const loadOpenWords = async () => {
  const page = await api.listWords(adminLanguage(), "attention").catch(() => null);
  if (page) openWords.value = page.counts.attention;
};

const version = ref<{ version: string; commit: string | null } | null>(null);
onMounted(async () => {
  version.value = await api.serverVersion().catch(() => null);
});

onMounted(loadOpenWords);
onMounted(() =>
  run(async () => {
    const [nextSettings] = await Promise.all([api.serverSettings(), loadAccess()]);
    settings.value = nextSettings;
  }),
);
</script>

<template>
  <div class="server-settings">
    <aside>
      <RouterLink to="/" class="muted back">← {{ t("Dashboard") }}</RouterLink>
      <h1>{{ t("Server settings") }}</h1>
      <nav :aria-label="t('Server settings')">
        <template v-for="entry in sections" :key="entry.id">
          <RouterLink
            :to="subsections[entry.id] ? { name: entry.id } : { name: 'settings', params: { section: entry.id } }"
            :class="{ open: subsections[entry.id] && section === entry.id }"
          >
            {{ t(entry.label) }}
            <span v-if="entry.id === 'words' && openWords" class="nav-count" :title="t('{n} word needs attention|{n} words need attention', { n: openWords })">{{ openWords }}</span>
            <span v-if="subsections[entry.id]" class="nav-caret" aria-hidden="true"></span>
          </RouterLink>
          <!-- Klappt auf, solange der Bereich offen ist -->
          <div v-if="subsections[entry.id] && section === entry.id" class="subnav" role="group" :aria-label="t(entry.label)">
            <RouterLink
              v-for="sub in subsections[entry.id]"
              :key="sub.id"
              :to="{ name: entry.id, params: { tab: sub.id } }"
              :class="{ active: openTab === sub.id }"
              :aria-current="openTab === sub.id ? 'page' : undefined"
            >
              {{ t(sub.label) }}
            </RouterLink>
          </div>
        </template>
      </nav>
      <p v-if="version" class="muted server-version">
        {{ t("Version {version}", { version: version.version }) }}
        <a v-if="version.commit" :href="`https://github.com/Tsamsiyu1/Watchabulary/commit/${version.commit}`" target="_blank" rel="noopener">({{ version.commit.slice(0, 7) }})</a>
      </p>
    </aside>

    <div class="account">
      <p v-if="message" class="success" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <ServerStatistics v-if="section === 'statistics'" />
      <ImportSection v-else-if="section === 'import'" />
      <LibraryManager v-else-if="section === 'libraries'" />
      <WordManager v-else-if="section === 'words'" @open="openWords = $event" />
      <DictionarySection v-else-if="section === 'dictionary'" />
      <AgeRatings v-else-if="section === 'ratings'" />
      <template v-else-if="settings">
        <LanguageSettings v-if="section === 'languages'" :active="settings.activeLanguages" :titles="titles" :busy="busy" @save="saveActiveLanguages" />
        <UserManager v-else-if="section === 'users' && userTab === 'accounts'" :oidc-name="settings.oidcName" />
        <div v-else-if="section === 'users'" class="import-section">
          <section class="card">
            <h2>{{ t("Registration") }}</h2>
            <div class="stack">
              <label class="check">
                <input
                  type="checkbox"
                  :checked="settings.allowRegistration"
                  :disabled="busy || isLocked('allowRegistration')"
                  @change="saveRegistration"
                />
                {{ t("New users can create their own account") }}
              </label>
            </div>
            <p v-if="isLocked('allowRegistration')" class="muted hint">{{ t("Set by the environment variable ALLOW_REGISTRATION.") }}</p>
            <p v-if="settings.jellyfinUrl" class="muted hint">{{ t("Anyone with a Jellyfin account on your server can always sign in.") }}</p>
          </section>
          <section class="card">
            <h2>{{ t("Access for new users") }}</h2>
            <p class="muted">{{ t("What an account can see when it is created, no matter how the user signs in. Existing ones are changed under “Accounts”.") }}</p>
            <AccessEditor v-if="defaultAccess" :access="defaultAccess" :titles="titles" :libraries="libraries" :busy="busy" @save="saveDefaultAccess" />
          </section>
        </div>
        <ConnectionSettings v-else :tab="tab" :settings="settings" :busy="busy" :save="save" />
      </template>
      <p v-else-if="!error" class="muted">{{ t("Loading …") }}</p>
    </div>
  </div>
</template>
