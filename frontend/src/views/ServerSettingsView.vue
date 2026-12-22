<script setup lang="ts">
import { onMounted, reactive, ref, watch } from "vue";

import { api, type AdminUser, type ServerSettings } from "../api/client";
import { currentUser, loadConfig } from "../auth";
import DictionarySection from "../components/DictionarySection.vue";
import ImportSection from "../components/ImportSection.vue";
import SubtitleManager from "../components/SubtitleManager.vue";
import WordManager from "../components/WordManager.vue";

type Section = "import" | "subtitles" | "words" | "dictionary" | "users" | "registration" | "jellyfin" | "jimaku" | "opensubtitles" | "tmdb";
const props = defineProps<{ section: Section }>();
const sections: { id: Section; label: string }[] = [
  { id: "import", label: "Import" },
  { id: "subtitles", label: "Subtitles" },
  { id: "words", label: "Words" },
  { id: "dictionary", label: "Dictionary" },
  { id: "users", label: "Users" },
  { id: "registration", label: "Registration" },
  { id: "jellyfin", label: "Jellyfin" },
  { id: "jimaku", label: "Jimaku" },
  { id: "opensubtitles", label: "OpenSubtitles" },
  { id: "tmdb", label: "TMDB" },
];

const settings = ref<ServerSettings | null>(null);
const users = ref<AdminUser[]>([]);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);
/** Wörter ohne Bedeutung, als Hinweis in der Navigation */
const openWords = ref(0);

const jellyfinUrl = ref("");
const tmdbApiKey = ref("");
const tmdbLanguage = ref("");
const jimakuApiKey = ref("");
const openSubtitles = reactive({ apiKey: "", username: "", password: "" });
const newUser = reactive({ username: "", password: "", isAdmin: false });
/** Nutzer, für den gerade ein neues Passwort eingegeben wird */
const resetFor = ref<number | null>(null);
const resetPassword = ref("");

const isLocked = (key: string) => settings.value?.locked.includes(key) ?? false;
const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function show(next: ServerSettings) {
  settings.value = next;
  jellyfinUrl.value = next.jellyfinUrl ?? "";
  tmdbLanguage.value = next.tmdbLanguage;
  tmdbApiKey.value = "";
  jimakuApiKey.value = "";
  Object.assign(openSubtitles, { apiKey: "", username: next.openSubtitlesUsername ?? "", password: "" });
}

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
    show(await api.saveServerSettings(patch));
    await loadConfig();
  }, success);

async function saveRegistration(event: Event) {
  const input = event.target as HTMLInputElement;
  const allow = input.checked;
  const saved = await save({ allowRegistration: allow }, allow ? "Registration is open." : "Registration is closed.");
  if (!saved) input.checked = settings.value?.allowRegistration ?? !allow;
}

const saveTmdb = () =>
  save(
    {
      ...(isLocked("tmdbLanguage") ? {} : { tmdbLanguage: tmdbLanguage.value }),
      ...(tmdbApiKey.value.trim() ? { tmdbApiKey: tmdbApiKey.value } : {}),
    },
    "TMDB settings saved.",
  );

function saveOpenSubtitles() {
  const { apiKey, password } = openSubtitles;
  const username = openSubtitles.username.trim();
  return save(
    {
      ...(apiKey.trim() ? { openSubtitlesApiKey: apiKey } : {}),
      ...(isLocked("openSubtitlesUsername") ? {} : { openSubtitlesUsername: username || null }),
      // Ohne Benutzername braucht es auch kein Passwort mehr
      ...(isLocked("openSubtitlesPassword") ? {} : !username ? { openSubtitlesPassword: null } : password ? { openSubtitlesPassword: password } : {}),
    },
    "OpenSubtitles settings saved.",
  );
}

const removeOpenSubtitles = () =>
  save({ openSubtitlesApiKey: null, openSubtitlesUsername: null, openSubtitlesPassword: null }, "OpenSubtitles removed.");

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

// Meldungen und nicht gespeicherte Eingaben gehören zum verlassenen Bereich
watch(
  () => props.section,
  () => {
    message.value = null;
    error.value = null;
    resetFor.value = null;
    if (settings.value) show(settings.value);
    // Import und Wörterbuch ändern die Zahl, die Wörterseite meldet sie selbst
    if (props.section !== "words") loadOpenWords();
  },
);

const loadOpenWords = async () => {
  const page = await api.listWords("attention").catch(() => null);
  if (page) openWords.value = page.counts.attention;
};

onMounted(loadOpenWords);
onMounted(() =>
  run(async () => {
    const [nextSettings] = await Promise.all([api.serverSettings(), loadUsers()]);
    show(nextSettings);
  }),
);
</script>

<template>
  <div class="server-settings">
    <aside>
      <RouterLink to="/" class="muted back">← Library</RouterLink>
      <h1>Server settings</h1>
      <nav aria-label="Server settings">
        <RouterLink v-for="entry in sections" :key="entry.id" :to="{ name: 'settings', params: { section: entry.id } }">
          {{ entry.label }}
          <span v-if="entry.id === 'words' && openWords" class="nav-count" :title="`${openWords} words need attention`">{{ openWords }}</span>
        </RouterLink>
      </nav>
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
                    {{ user.words === 1 ? "word" : "words" }}<template v-if="user.jellyfinLinked"> · Jellyfin</template>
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

        <section v-else-if="section === 'jellyfin'" class="card">
          <h2>Jellyfin</h2>
          <p class="muted">Sign in with Jellyfin, import episodes and watch scenes. Leave empty to turn it off.</p>
          <form class="stack" @submit.prevent="save({ jellyfinUrl }, 'Jellyfin settings saved.')">
            <label>
              Server URL
              <input v-model="jellyfinUrl" type="url" placeholder="https://jellyfin.example.org" :disabled="isLocked('jellyfinUrl')" />
            </label>
            <p v-if="isLocked('jellyfinUrl')" class="muted hint">Set by the environment variable JELLYFIN_URL.</p>
            <button v-else type="submit" :disabled="busy">Save</button>
          </form>
        </section>

        <section v-else-if="section === 'jimaku'" class="card">
          <h2>Jimaku</h2>
          <p class="muted">
            Finds Japanese subtitles, mainly for anime.
            {{ settings.jimakuConfigured ? "An API key is set." : "No API key set." }}
            You can create a free key on your account page on
            <a href="https://jimaku.cc/account" target="_blank" rel="noopener noreferrer">jimaku.cc</a>.
          </p>
          <form class="stack" @submit.prevent="save({ jimakuApiKey }, 'Jimaku settings saved.')">
            <label>
              API key
              <input
                v-model="jimakuApiKey"
                type="password"
                autocomplete="off"
                required
                :placeholder="settings.jimakuConfigured ? 'Enter a new key to replace the current one' : ''"
                :disabled="isLocked('jimakuApiKey')"
              />
            </label>
            <p v-if="isLocked('jimakuApiKey')" class="muted hint">Set by the environment variable JIMAKU_API_KEY.</p>
            <div v-else class="user-actions">
              <button type="submit" :disabled="busy">Save</button>
              <button v-if="settings.jimakuConfigured" type="button" :disabled="busy" @click="save({ jimakuApiKey: null }, 'Jimaku removed.')">
                Remove
              </button>
            </div>
          </form>
        </section>

        <section v-else-if="section === 'opensubtitles'" class="card">
          <h2>OpenSubtitles</h2>
          <p class="muted">
            Finds Japanese subtitles for episodes and movies that have none.
            {{ settings.openSubtitlesConfigured ? "An API key is set." : "No API key set." }}
            You can create a free key on
            <a href="https://www.opensubtitles.com/en/consumers" target="_blank" rel="noopener noreferrer">opensubtitles.com</a>.
          </p>
          <form class="stack" @submit.prevent="saveOpenSubtitles">
            <label>
              API key
              <input
                v-model="openSubtitles.apiKey"
                type="password"
                autocomplete="off"
                :required="!settings.openSubtitlesConfigured"
                :placeholder="settings.openSubtitlesConfigured ? 'Leave empty to keep the current key' : ''"
                :disabled="isLocked('openSubtitlesApiKey')"
              />
            </label>
            <p class="muted hint">The account is optional. It raises the daily download limit.</p>
            <label>
              Username
              <input v-model="openSubtitles.username" autocomplete="off" :disabled="isLocked('openSubtitlesUsername')" />
            </label>
            <label>
              Password
              <input
                v-model="openSubtitles.password"
                type="password"
                autocomplete="new-password"
                :placeholder="settings.openSubtitlesPasswordSet ? 'Leave empty to keep the current password' : ''"
                :disabled="isLocked('openSubtitlesPassword')"
              />
            </label>
            <p v-if="settings.locked.some((key) => key.startsWith('openSubtitles'))" class="muted hint">
              Disabled fields are set by environment variables (OPENSUBTITLES_…).
            </p>
            <div class="user-actions">
              <button type="submit" :disabled="busy">Save</button>
              <button
                v-if="settings.openSubtitlesConfigured && !settings.locked.some((key) => key.startsWith('openSubtitles'))"
                type="button"
                :disabled="busy"
                @click="removeOpenSubtitles"
              >
                Remove
              </button>
            </div>
          </form>
        </section>

        <section v-else class="card">
          <h2>TMDB</h2>
          <p class="muted">
            Posters and episode images for uploaded subtitles.
            {{ settings.tmdbConfigured ? "An API key is set." : "No API key set." }}
          </p>
          <form class="stack" @submit.prevent="saveTmdb">
            <label>
              API key or read access token
              <input
                v-model="tmdbApiKey"
                type="password"
                autocomplete="off"
                :placeholder="settings.tmdbConfigured ? 'Leave empty to keep the current key' : ''"
                :disabled="isLocked('tmdbApiKey')"
              />
            </label>
            <p v-if="isLocked('tmdbApiKey')" class="muted hint">Set by the environment variable TMDB_API_KEY.</p>
            <label>
              Language
              <input v-model="tmdbLanguage" placeholder="en-US" required :disabled="isLocked('tmdbLanguage')" />
            </label>
            <p v-if="isLocked('tmdbLanguage')" class="muted hint">Set by the environment variable TMDB_LANGUAGE.</p>
            <div class="user-actions">
              <button type="submit" :disabled="busy || (isLocked('tmdbApiKey') && isLocked('tmdbLanguage'))">Save</button>
              <button
                v-if="settings.tmdbConfigured && !isLocked('tmdbApiKey')"
                type="button"
                :disabled="busy"
                @click="save({ tmdbApiKey: null }, 'TMDB key removed.')"
              >
                Remove key
              </button>
            </div>
          </form>
        </section>
      </template>
      <p v-else-if="!error" class="muted">Loading …</p>
    </div>
  </div>
</template>
