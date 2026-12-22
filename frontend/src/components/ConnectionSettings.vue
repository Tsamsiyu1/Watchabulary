<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";

import { api, type ServerSettings } from "../api/client";
import { authConfig } from "../auth";
import { connectionTabs, type ConnectionTab } from "../connections";

/** Server-Einstellungen: Verbindungen zu anderen Diensten, nach Zweck auf Tabs verteilt. */
type Patch = Parameters<typeof api.saveServerSettings>[0];
const props = defineProps<{
  tab: ConnectionTab;
  settings: ServerSettings;
  busy: boolean;
  save: (patch: Patch, success: string) => Promise<boolean>;
  update: (action: () => Promise<ServerSettings>, success: string) => Promise<boolean>;
}>();

const jellyfinUrl = ref(props.settings.jellyfinUrl ?? "");
const jellyfinLogin = reactive({ username: "", password: "" });
const scenes = reactive({ videoQuality: props.settings.videoQuality, sceneLeadIn: props.settings.sceneLeadIn, sceneLeadOut: props.settings.sceneLeadOut });
const tmdbApiKey = ref("");
const tmdbLanguage = ref(props.settings.tmdbLanguage);
const jimakuApiKey = ref("");
const deeplApiKey = ref("");
const deeplUsage = ref<{ used: number; limit: number } | null>(null);
const bookorbit = reactive({ url: props.settings.bookorbitUrl ?? "", apiKey: "" });
const openSubtitles = reactive({ apiKey: "", username: props.settings.openSubtitlesUsername ?? "", password: "" });
const oidcFields = ({ settings } = props) => ({
  issuer: settings.oidcIssuer ?? "",
  clientId: settings.oidcClientId ?? "",
  clientSecret: "",
  name: settings.oidcName,
  allowSignUp: settings.oidcAllowSignUp,
  publicUrl: settings.publicUrl ?? window.location.origin,
});
const oidc = reactive(oidcFields());
/** Diese Adresse muss beim Anbieter eingetragen sein. */
const callbackUrl = computed(() => (URL.canParse(oidc.publicUrl) ? `${new URL(oidc.publicUrl).origin}/api/auth/callback/oidc` : ""));

const isLocked = (key: string) => props.settings.locked.includes(key);

/** Speichert und setzt nur die Felder dieses Dienstes zurück, Eingaben bei den anderen bleiben stehen. */
async function store(patch: Patch, success: string) {
  if (!(await props.save(patch, success))) return;
  const { settings } = props;
  if ("jellyfinUrl" in patch) jellyfinUrl.value = settings.jellyfinUrl ?? "";
  if ("tmdbApiKey" in patch) tmdbApiKey.value = "";
  if ("tmdbLanguage" in patch) tmdbLanguage.value = settings.tmdbLanguage;
  if ("jimakuApiKey" in patch) jimakuApiKey.value = "";
  if ("deeplApiKey" in patch) deeplApiKey.value = "";
  if (Object.keys(patch).some((key) => key.startsWith("bookorbit"))) Object.assign(bookorbit, { url: settings.bookorbitUrl ?? "", apiKey: "" });
  if (Object.keys(patch).some((key) => key.startsWith("oidc"))) Object.assign(oidc, oidcFields());
  if (Object.keys(patch).some((key) => key.startsWith("openSubtitles"))) {
    Object.assign(openSubtitles, { apiKey: "", username: settings.openSubtitlesUsername ?? "", password: "" });
  }
}

watch(
  () => props.tab === "translation" && props.settings.deeplConfigured,
  async (show) => {
    deeplUsage.value = show ? await api.deeplUsage().catch(() => null) : null;
  },
  { immediate: true },
);

async function signInJellyfin() {
  const { username, password } = jellyfinLogin;
  const done = await props.update(() => api.signInJellyfin(username, password), "Signed in to Jellyfin.");
  Object.assign(jellyfinLogin, { username: done ? "" : username, password: "" });
}

const signOutJellyfin = () => props.update(() => api.signOutJellyfin(), "Signed out of Jellyfin.");

const saveTmdb = () =>
  store(
    {
      ...(isLocked("tmdbLanguage") ? {} : { tmdbLanguage: tmdbLanguage.value }),
      ...(tmdbApiKey.value.trim() ? { tmdbApiKey: tmdbApiKey.value } : {}),
    },
    "TMDB settings saved.",
  );

function saveOpenSubtitles() {
  const { apiKey, password } = openSubtitles;
  const username = openSubtitles.username.trim();
  return store(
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
  store({ openSubtitlesApiKey: null, openSubtitlesUsername: null, openSubtitlesPassword: null }, "OpenSubtitles removed.");

const bookorbitLocked = computed(() => props.settings.locked.some((key) => key.startsWith("bookorbit")));

const saveBookorbit = () =>
  store(
    {
      ...(isLocked("bookorbitUrl") ? {} : { bookorbitUrl: bookorbit.url }),
      ...(bookorbit.apiKey.trim() ? { bookorbitApiKey: bookorbit.apiKey } : {}),
    },
    "BookOrbit settings saved.",
  );

const oidcLocked = computed(() => props.settings.locked.some((key) => key.startsWith("oidc")));

function saveOidc() {
  const patch: Patch = {
    oidcIssuer: oidc.issuer,
    oidcClientId: oidc.clientId,
    ...(oidc.clientSecret.trim() ? { oidcClientSecret: oidc.clientSecret } : {}),
    oidcName: oidc.name,
    oidcAllowSignUp: oidc.allowSignUp,
    publicUrl: oidc.publicUrl,
  };
  const open = Object.entries(patch).filter(([key]) => !isLocked(key));
  return store(Object.fromEntries(open) as Patch, "Sign-in settings saved.");
}

const removeOidc = () =>
  store(
    { oidcIssuer: null, oidcClientId: null, oidcClientSecret: null, oidcName: null, oidcAllowSignUp: null, ...(isLocked("publicUrl") ? {} : { publicUrl: null }) },
    "Sign-in provider removed.",
  );
</script>

<template>
  <nav class="tabs" aria-label="Connections">
    <RouterLink v-for="entry in connectionTabs" :key="entry.id" :to="{ name: 'connections', params: { tab: entry.id } }" :class="{ active: tab === entry.id }">
      {{ entry.label }}
    </RouterLink>
  </nav>

  <template v-if="tab === 'media'">
    <section class="card">
      <h2>Jellyfin</h2>
      <p class="muted">Import episodes, watch scenes and sign in with Jellyfin. Leave empty to turn it off.</p>
      <form class="stack" @submit.prevent="store({ jellyfinUrl }, 'Jellyfin settings saved.')">
        <label>
          Server URL
          <input v-model="jellyfinUrl" type="url" placeholder="https://jellyfin.example.org" :disabled="isLocked('jellyfinUrl')" />
        </label>
        <p v-if="isLocked('jellyfinUrl')" class="muted hint">Set by the environment variable JELLYFIN_URL.</p>
        <button v-else type="submit" :disabled="busy">Save</button>
      </form>

      <template v-if="settings.jellyfinUrl">
        <h3>Jellyfin account</h3>
        <template v-if="settings.jellyfinAccount">
          <p>
            Signed in as <strong>{{ settings.jellyfinAccount }}</strong>. Everyone watches scenes through this account.
          </p>
          <button type="button" :disabled="busy" @click="signOutJellyfin">Sign out</button>
        </template>
        <template v-else>
          <p class="muted">
            Imports, images and scenes use this account for everyone. A separate Jellyfin user that only sees your anime
            library is a good choice. The password is not saved.
          </p>
          <form class="stack" @submit.prevent="signInJellyfin">
            <label>
              Jellyfin username
              <input v-model="jellyfinLogin.username" autocomplete="off" required />
            </label>
            <label>
              Jellyfin password
              <input v-model="jellyfinLogin.password" type="password" autocomplete="off" />
            </label>
            <button type="submit" :disabled="busy">Sign in</button>
          </form>
        </template>
      </template>
    </section>

    <section v-if="settings.jellyfinUrl" class="card">
      <h2>Scenes</h2>
      <p class="muted">How videos from Jellyfin play, for everyone. Changes apply to the next scene.</p>
      <form class="stack" @submit.prevent="store({ ...scenes }, 'Scene settings saved.')">
        <label>
          Video quality
          <select v-model="scenes.videoQuality">
            <option value="480p">480p (up to 1.5 Mbit/s)</option>
            <option value="720p">720p (up to 4 Mbit/s)</option>
            <option value="1080p">1080p (up to 8 Mbit/s)</option>
            <option value="original">Original resolution (up to 40 Mbit/s)</option>
          </select>
        </label>
        <p class="muted hint">Videos are never enlarged. Higher quality needs a faster connection and more work from your Jellyfin server.</p>
        <label>
          Seconds before the line
          <input v-model.number="scenes.sceneLeadIn" type="number" min="0" max="10" step="0.5" required />
        </label>
        <label>
          Seconds after the line
          <input v-model.number="scenes.sceneLeadOut" type="number" min="0" max="10" step="0.5" required />
        </label>
        <p class="muted hint">A scene never starts before the beginning of the video or runs past its end.</p>
        <button type="submit" :disabled="busy">Save</button>
      </form>
    </section>

    <section class="card">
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
            @click="store({ tmdbApiKey: null }, 'TMDB key removed.')"
          >
            Remove key
          </button>
        </div>
      </form>
    </section>
  </template>

  <template v-else-if="tab === 'subtitles'">
    <section class="card">
      <h2>Jimaku</h2>
      <p class="muted">
        Finds Japanese subtitles, mainly for anime.
        {{ settings.jimakuConfigured ? "An API key is set." : "No API key set." }}
        You can create a free key on your account page on
        <a href="https://jimaku.cc/account" target="_blank" rel="noopener noreferrer">jimaku.cc</a>.
      </p>
      <form class="stack" @submit.prevent="store({ jimakuApiKey }, 'Jimaku settings saved.')">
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
          <button v-if="settings.jimakuConfigured" type="button" :disabled="busy" @click="store({ jimakuApiKey: null }, 'Jimaku removed.')">
            Remove
          </button>
        </div>
      </form>
    </section>

    <section class="card">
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
  </template>

  <template v-else-if="tab === 'books'">
    <section class="card">
      <h2>BookOrbit</h2>
      <p class="muted">
        Import books directly from your <a href="https://github.com/bookorbit/bookorbit" target="_blank" rel="noopener noreferrer">BookOrbit</a> library.
        {{ settings.bookorbitConfigured ? "BookOrbit is connected." : "Not connected." }}
      </p>
      <p class="muted">
        Create a key in BookOrbit in your account settings under “API keys”: access “Read only”, and under “Extra
        permissions” tick “Download books”. When the key expires, enter a new one here.
      </p>
      <form class="stack" @submit.prevent="saveBookorbit">
        <label>
          Server URL
          <input v-model="bookorbit.url" type="url" placeholder="https://books.example.org" required :disabled="isLocked('bookorbitUrl')" />
        </label>
        <label>
          API key
          <input
            v-model="bookorbit.apiKey"
            type="password"
            autocomplete="off"
            :required="!settings.bookorbitConfigured && !isLocked('bookorbitApiKey')"
            :placeholder="settings.bookorbitConfigured ? 'Leave empty to keep the current key' : 'bok_…'"
            :disabled="isLocked('bookorbitApiKey')"
          />
        </label>
        <p v-if="bookorbitLocked" class="muted hint">Disabled fields are set by environment variables (BOOKORBIT_…).</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy || (isLocked('bookorbitUrl') && isLocked('bookorbitApiKey'))">Save</button>
          <button
            v-if="settings.bookorbitConfigured && !bookorbitLocked"
            type="button"
            :disabled="busy"
            @click="store({ bookorbitUrl: null, bookorbitApiKey: null }, 'BookOrbit removed.')"
          >
            Remove
          </button>
        </div>
      </form>
    </section>
  </template>

  <template v-else-if="tab === 'sign-in'">
    <section class="card">
      <h2>OpenID Connect</h2>
      <p class="muted">
        Sign in with your own provider, e.g. Authentik, Keycloak or Authelia.
        {{ settings.oidcConfigured ? "A provider is set up." : "No provider set up." }}
        <template v-if="authConfig.passwordLogin">Passwords keep working unless you set the environment variable PASSWORD_LOGIN=false.</template>
        <template v-else>Password sign-in is turned off by the environment variable PASSWORD_LOGIN.</template>
      </p>
      <form class="stack" @submit.prevent="saveOidc">
        <label>
          Watchabulary URL
          <input v-model="oidc.publicUrl" type="url" required :disabled="isLocked('publicUrl')" />
        </label>
        <p v-if="isLocked('publicUrl')" class="muted hint">Set by the environment variable BASE_URL.</p>
        <p class="muted hint">The address you use to open Watchabulary. Enter this redirect URI in your provider: <code>{{ callbackUrl }}</code></p>
        <label>
          Issuer or configuration URL
          <input v-model="oidc.issuer" type="url" placeholder="https://auth.example.org/application/o/watchabulary/" required :disabled="isLocked('oidcIssuer')" />
        </label>
        <label>
          Client ID
          <input v-model="oidc.clientId" autocomplete="off" required :disabled="isLocked('oidcClientId')" />
        </label>
        <label>
          Client secret
          <input
            v-model="oidc.clientSecret"
            type="password"
            autocomplete="new-password"
            :required="!settings.oidcClientSecretSet"
            :placeholder="settings.oidcClientSecretSet ? 'Leave empty to keep the current secret' : ''"
            :disabled="isLocked('oidcClientSecret')"
          />
        </label>
        <label>
          Name on the sign-in button
          <input v-model="oidc.name" placeholder="Authentik" maxlength="50" :disabled="isLocked('oidcName')" />
        </label>
        <label class="check">
          <input v-model="oidc.allowSignUp" type="checkbox" :disabled="isLocked('oidcAllowSignUp')" />
          Create an account at first sign-in
        </label>
        <p class="muted hint">
          This also applies when registration is closed. An existing account with the same username is always linked
          automatically, including admins. Users should not be able to change their username in the provider themselves.
        </p>
        <p v-if="oidcLocked" class="muted hint">Disabled fields are set by environment variables (OIDC_…).</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy">Save</button>
          <button v-if="settings.oidcConfigured && !oidcLocked" type="button" :disabled="busy" @click="removeOidc">Remove</button>
        </div>
      </form>
    </section>
  </template>

  <template v-else>
    <section class="card">
      <h2>DeepL</h2>
      <p class="muted">
        Translates the example sentence on each flashcard and shows what the word means in it. Each line is translated once
        and then saved. To do this, subtitle lines are sent to DeepL.
      </p>
      <p class="muted">
        {{ settings.deeplConfigured ? "An API key is set." : "No API key set." }}
        <template v-if="deeplUsage">
          Used in this billing period: {{ deeplUsage.used.toLocaleString("en-US") }}<template v-if="deeplUsage.limit < 1e12"> of {{ deeplUsage.limit.toLocaleString("en-US") }}</template> characters.
        </template>
        You can create a free key on
        <a href="https://www.deepl.com/en/pro#api" target="_blank" rel="noopener noreferrer">deepl.com</a>.
      </p>
      <form class="stack" @submit.prevent="store({ deeplApiKey }, 'DeepL settings saved.')">
        <label>
          API key
          <input
            v-model="deeplApiKey"
            type="password"
            autocomplete="off"
            required
            :placeholder="settings.deeplConfigured ? 'Enter a new key to replace the current one' : ''"
            :disabled="isLocked('deeplApiKey')"
          />
        </label>
        <p v-if="isLocked('deeplApiKey')" class="muted hint">Set by the environment variable DEEPL_API_KEY.</p>
        <div v-else class="user-actions">
          <button type="submit" :disabled="busy">Save</button>
          <button v-if="settings.deeplConfigured" type="button" :disabled="busy" @click="store({ deeplApiKey: null }, 'DeepL removed.')">
            Remove
          </button>
        </div>
      </form>
    </section>
  </template>
</template>
