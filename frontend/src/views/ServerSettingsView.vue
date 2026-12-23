<script setup lang="ts">
import { onMounted, reactive, ref, watch } from "vue";

import { api, type AdminUser, type ServerSettings } from "../api/client";
import { currentUser, loadConfig } from "../auth";
import { connectionTabs, type ConnectionTab } from "../connections";
import ConnectionSettings from "../components/ConnectionSettings.vue";
import DictionarySection from "../components/DictionarySection.vue";
import ImportSection from "../components/ImportSection.vue";
import SubtitleManager from "../components/SubtitleManager.vue";
import WordManager from "../components/WordManager.vue";

type Section = "import" | "subtitles" | "words" | "dictionary" | "users" | "registration" | "connections";
const props = withDefaults(defineProps<{ section: Section; tab?: ConnectionTab }>(), { tab: "media" });
const sections: { id: Section; label: string }[] = [
  { id: "import", label: "Import" },
  { id: "subtitles", label: "Subtitles & books" },
  { id: "words", label: "Words" },
  { id: "dictionary", label: "Dictionary" },
  { id: "users", label: "Users" },
  { id: "registration", label: "Registration" },
  { id: "connections", label: "Connections" },
];

const settings = ref<ServerSettings | null>(null);
const users = ref<AdminUser[]>([]);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
/** Wörter ohne Bedeutung, als Hinweis in der Navigation */
const openWords = ref(0);

const newUser = reactive({ username: "", password: "", isAdmin: false });
/** Nutzer, für den gerade ein neues Passwort eingegeben wird */
const resetFor = ref<number | null>(null);
const resetPassword = ref("");

const isLocked = (key: string) => settings.value?.locked.includes(key) ?? false;
const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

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

/** Aktion, die neue Einstellungen liefert */
const update = (action: () => Promise<ServerSettings>, success: string) =>
  run(async () => {
    settings.value = await action();
    await loadConfig();
  }, success);
const save = (patch: Parameters<typeof api.saveServerSettings>[0], success: string) => update(() => api.saveServerSettings(patch), success);

async function saveRegistration(event: Event) {
  const input = event.target as HTMLInputElement;
  const allow = input.checked;
  const saved = await save({ allowRegistration: allow }, allow ? "Registration is open." : "Registration is closed.");
  if (!saved) input.checked = settings.value?.allowRegistration ?? !allow;
}

const loadUsers = async () => {
  users.value = await api.listUsers();
};

/** Aktion an einem Konto, danach die Liste neu laden. */
const change = (action: () => Promise<unknown>, success: string) =>
  run(async () => {
    await action();
    await loadUsers();
  }, success);

async function addUser() {
  const { username } = newUser;
  if (await change(() => api.createUser({ ...newUser }), `Account ${username} created.`)) {
    Object.assign(newUser, { username: "", password: "", isAdmin: false });
  }
}

function openReset(user: AdminUser) {
  resetFor.value = resetFor.value === user.id ? null : user.id;
  resetPassword.value = "";
}

async function submitReset(user: AdminUser) {
  const done = await change(
    () => api.resetUserPassword(user.id, resetPassword.value),
    `New password set for ${user.displayName}. They have been signed out everywhere.`,
  );
  if (done) openReset(user);
}

const toggleAdmin = (user: AdminUser) =>
  change(
    () => api.setUserAdmin(user.id, !user.isAdmin),
    user.isAdmin ? `${user.displayName} is no longer an admin.` : `${user.displayName} is now an admin.`,
  );

function removeUser(user: AdminUser) {
  const words = `${user.words} ${user.words === 1 ? "word" : "words"}`;
  if (!window.confirm(`Delete ${user.displayName}? Their learning progress (${words}) will be deleted for good.`)) return;
  change(() => api.deleteUser(user.id), `Account ${user.displayName} deleted.`);
}

// Meldungen gehören zum verlassenen Bereich
watch(
  () => [props.section, props.tab],
  () => {
    message.value = null;
    error.value = null;
    resetFor.value = null;
    // Import und Wörterbuch ändern die Zahl, die Wörterseite meldet sie selbst
    if (props.section !== "words") loadOpenWords();
  },
);

const loadOpenWords = async () => {
  const page = await api.listWords("attention").catch(() => null);
  if (page) openWords.value = page.counts.attention;
};

const version = ref<{ version: string; commit: string | null } | null>(null);
onMounted(async () => {
  version.value = await api.serverVersion().catch(() => null);
});

onMounted(loadOpenWords);
onMounted(() =>
  run(async () => {
    const [nextSettings] = await Promise.all([api.serverSettings(), loadUsers()]);
    settings.value = nextSettings;
  }),
);
</script>

<template>
  <div class="server-settings">
    <aside>
      <RouterLink to="/" class="muted back">← Library</RouterLink>
      <h1>Server settings</h1>
      <nav aria-label="Server settings">
        <template v-for="entry in sections" :key="entry.id">
          <RouterLink :to="entry.id === 'connections' ? { name: 'connections' } : { name: 'settings', params: { section: entry.id } }" :class="{ open: entry.id === 'connections' && section === 'connections' }">
            {{ entry.label }}
            <span v-if="entry.id === 'words' && openWords" class="nav-count" :title="`${openWords} words need attention`">{{ openWords }}</span>
            <span v-if="entry.id === 'connections'" class="nav-caret" aria-hidden="true"></span>
          </RouterLink>
          <!-- Klappt auf, solange der Bereich offen ist -->
          <div v-if="entry.id === 'connections' && section === 'connections'" class="subnav" role="group" aria-label="Connections">
            <RouterLink
              v-for="sub in connectionTabs"
              :key="sub.id"
              :to="{ name: 'connections', params: { tab: sub.id } }"
              :class="{ active: tab === sub.id }"
              :aria-current="tab === sub.id ? 'page' : undefined"
            >
              {{ sub.label }}
            </RouterLink>
          </div>
        </template>
      </nav>
      <p v-if="version" class="muted server-version">
        Version {{ version.version }}
        <a v-if="version.commit" :href="`https://github.com/Tsamsiyu1/Watchabulary/commit/${version.commit}`" target="_blank" rel="noopener">({{ version.commit.slice(0, 7) }})</a>
      </p>
    </aside>

    <div class="account">
      <p v-if="message" class="success" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <ImportSection v-if="section === 'import'" />
      <SubtitleManager v-else-if="section === 'subtitles'" />
      <WordManager v-else-if="section === 'words'" @open="openWords = $event" />
      <DictionarySection v-else-if="section === 'dictionary'" />
      <template v-else-if="settings">
        <section v-if="section === 'users'" class="card">
          <h2>Users</h2>
          <ul class="user-list">
            <li v-for="user in users" :key="user.id">
              <div class="user-row">
                <div>
                  <strong>{{ user.displayName }}</strong>
                  <span v-if="user.isAdmin" class="badge">Admin</span>
                  <span v-if="user.id === currentUser?.id" class="badge">You</span>
                  <p class="muted">
                    Joined {{ formatDate(user.createdAt) }} · {{ user.lastActiveAt ? `Last active ${formatDate(user.lastActiveAt)}` : "Not signed in" }} · {{ user.words }}
                    {{ user.words === 1 ? "word" : "words" }}<template v-if="user.jellyfinLinked"> · Jellyfin</template><template v-if="user.oidcLinked"> · {{ settings.oidcName }}</template>
                  </p>
                </div>
                <div v-if="user.id !== currentUser?.id" class="user-actions">
                  <button type="button" :disabled="busy" @click="openReset(user)">Reset password</button>
                  <button type="button" :disabled="busy" @click="toggleAdmin(user)">
                    {{ user.isAdmin ? "Remove admin" : "Make admin" }}
                  </button>
                  <button type="button" class="danger" :disabled="busy" @click="removeUser(user)">Delete</button>
                </div>
              </div>
              <form v-if="resetFor === user.id" class="stack" @submit.prevent="submitReset(user)">
                <label>
                  New password for {{ user.displayName }} (at least 8 characters)
                  <input v-model="resetPassword" type="password" autocomplete="new-password" minlength="8" required />
                </label>
                <button type="submit" :disabled="busy">Set password</button>
              </form>
            </li>
          </ul>

          <h3>Add user</h3>
          <form class="stack" @submit.prevent="addUser">
            <label>
              Username
              <input v-model="newUser.username" autocomplete="off" minlength="3" maxlength="32" required />
            </label>
            <label>
              Password (at least 8 characters)
              <input v-model="newUser.password" type="password" autocomplete="new-password" minlength="8" required />
            </label>
            <label class="check">
              <input v-model="newUser.isAdmin" type="checkbox" />
              Admin
            </label>
            <button type="submit" :disabled="busy">Add user</button>
          </form>
        </section>

        <section v-else-if="section === 'registration'" class="card">
          <h2>Registration</h2>
          <div class="stack">
            <label class="check">
              <input
                type="checkbox"
                :checked="settings.allowRegistration"
                :disabled="busy || isLocked('allowRegistration')"
                @change="saveRegistration"
              />
              New users can create their own account
            </label>
          </div>
          <p v-if="isLocked('allowRegistration')" class="muted hint">Set by the environment variable ALLOW_REGISTRATION.</p>
          <p v-if="settings.jellyfinUrl" class="muted hint">Anyone with a Jellyfin account on your server can always sign in.</p>
        </section>

        <ConnectionSettings v-else :tab="tab" :settings="settings" :busy="busy" :save="save" :update="update" />
      </template>
      <p v-else-if="!error" class="muted">Loading …</p>
    </div>
  </div>
</template>
