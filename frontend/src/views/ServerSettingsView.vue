<script setup lang="ts">
import { onMounted, reactive, ref, watch } from "vue";

import { describeAccess } from "../access";
import { api, type Access, type AdminTitle, type AdminUser, type LoginMethod, type ServerSettings } from "../api/client";
import { currentUser, loadConfig } from "../auth";
import AccessEditor from "../components/AccessEditor.vue";
import AgeRatings from "../components/AgeRatings.vue";
import { connectionTabs, type ConnectionTab } from "../connections";
import ConnectionSettings from "../components/ConnectionSettings.vue";
import DictionarySection from "../components/DictionarySection.vue";
import ImportSection from "../components/ImportSection.vue";
import SubtitleManager from "../components/SubtitleManager.vue";
import WordManager from "../components/WordManager.vue";

type Section = "import" | "subtitles" | "words" | "dictionary" | "users" | "registration" | "ratings" | "connections";
const props = withDefaults(defineProps<{ section: Section; tab?: ConnectionTab }>(), { tab: "media" });
const sections: { id: Section; label: string }[] = [
  { id: "import", label: "Import" },
  { id: "subtitles", label: "Subtitles & books" },
  { id: "words", label: "Words" },
  { id: "dictionary", label: "Dictionary" },
  { id: "users", label: "Users" },
  { id: "registration", label: "New users" },
  { id: "ratings", label: "Age ratings" },
  { id: "connections", label: "Connections" },
];

const settings = ref<ServerSettings | null>(null);
const users = ref<AdminUser[]>([]);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
/** Wörter ohne Bedeutung, als Hinweis in der Navigation */
const openWords = ref(0);

/** Für die Auswahl einzelner Titel beim Zugriff */
const titles = ref<AdminTitle[]>([]);
const defaultAccess = ref<Access | null>(null);
/** Nutzer, dessen Zugriff gerade bearbeitet wird */
const accessFor = ref<number | null>(null);

const newUser = reactive({ username: "", password: "", isAdmin: false });
/** Nutzer, für den gerade ein neues Passwort eingegeben wird */
const resetFor = ref<number | null>(null);
const resetPassword = ref("");

const isLocked = (key: string) => settings.value?.locked.includes(key) ?? false;
const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const loginName = (method: LoginMethod) => ({ password: "Password", oidc: settings.value?.oidcName ?? "OIDC", jellyfin: "Jellyfin" })[method];
const loginMethods = (user: AdminUser) =>
  [user.hasPassword && loginName("password"), user.oidcLinked && loginName("oidc"), user.jellyfinLinked && loginName("jellyfin")].filter(Boolean).join(", ") || "Nothing set up";
const lastLogin = (user: AdminUser) =>
  user.lastLoginAt
    ? `${formatTime(user.lastLoginAt)}${user.lastLoginMethod ? ` (${loginName(user.lastLoginMethod)})` : ""}`
    : "Never";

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

async function saveAccess(user: AdminUser, access: Access) {
  if (await change(() => api.setUserAccess(user.id, access), `Access of ${user.displayName} saved.`)) {
    accessFor.value = null;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

const saveDefaultAccess = (access: Access) =>
  run(async () => {
    defaultAccess.value = await api.saveDefaultAccess(access);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, "Access for new users saved. Existing accounts keep theirs.");

const loadAccess = async () => {
  [titles.value, defaultAccess.value] = await Promise.all([api.listTitles(), api.defaultAccess()]);
};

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
    accessFor.value = null;
    // Inzwischen kann etwas importiert worden sein oder eine andere Altersfreigabe haben
    if (props.section === "users" || props.section === "registration") run(() => Promise.all([loadUsers(), loadAccess()]));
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
    const [nextSettings] = await Promise.all([api.serverSettings(), loadUsers(), loadAccess()]);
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
      <AgeRatings v-else-if="section === 'ratings'" />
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
                  <dl class="user-facts muted">
                    <dt>Last sign-in</dt>
                    <dd>{{ lastLogin(user) }}</dd>
                    <dt>Signs in with</dt>
                    <dd>{{ loginMethods(user) }}</dd>
                    <dt>Access</dt>
                    <dd v-if="user.isAdmin">Everything, as an admin</dd>
                    <dd v-else>{{ describeAccess(user.access) }} ({{ user.access.visibleTitles }} of {{ titles.length }} titles)</dd>
                    <dt>Learning</dt>
                    <dd>
                      {{ user.words }} {{ user.words === 1 ? "word" : "words" }}, joined {{ formatDate(user.createdAt) }}<template v-if="user.lastActiveAt">, last active {{ formatDate(user.lastActiveAt) }}</template>
                    </dd>
                  </dl>
                </div>
                <div v-if="user.id !== currentUser?.id" class="user-actions">
                  <button v-if="!user.isAdmin" type="button" :disabled="busy" :aria-expanded="accessFor === user.id" @click="accessFor = accessFor === user.id ? null : user.id">
                    {{ accessFor === user.id ? "Cancel" : "Change access" }}
                  </button>
                  <button type="button" :disabled="busy" @click="openReset(user)">Reset password</button>
                  <button type="button" :disabled="busy" @click="toggleAdmin(user)">
                    {{ user.isAdmin ? "Remove admin" : "Make admin" }}
                  </button>
                  <button type="button" class="danger" :disabled="busy" @click="removeUser(user)">Delete</button>
                </div>
              </div>
              <AccessEditor v-if="accessFor === user.id" :access="user.access" :titles="titles" :busy="busy" @save="saveAccess(user, $event)" />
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
          <p class="muted hint">Starts with the access set under <RouterLink :to="{ name: 'settings', params: { section: 'registration' } }">New users</RouterLink>.</p>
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

        <div v-else-if="section === 'registration'" class="import-section">
        <section class="card">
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
        <section class="card">
          <h2>Access for new users</h2>
          <p class="muted">What an account can see when it is created, no matter how the user signs in. Change existing accounts under Users.</p>
          <AccessEditor v-if="defaultAccess" :access="defaultAccess" :titles="titles" :busy="busy" @save="saveDefaultAccess" />
        </section>
        </div>

        <ConnectionSettings v-else :tab="tab" :settings="settings" :busy="busy" :save="save" :update="update" />
      </template>
      <p v-else-if="!error" class="muted">Loading …</p>
    </div>
  </div>
</template>
