<script setup lang="ts">
import { computed, reactive, ref } from "vue";

import type { api, ServerSettings } from "../api/client";
import { authConfig } from "../auth";
import type { ConnectionTab } from "../connections";
import DeeplUsage from "./DeeplUsage.vue";
import TextWith from "./TextWith.vue";
import { t } from "../i18n";

/** Server-Einstellungen: Verbindungen zu anderen Diensten, nach Zweck auf Unterpunkte der Navigation verteilt. */
type Patch = Parameters<typeof api.saveServerSettings>[0];
const props = defineProps<{
  tab: ConnectionTab;
  settings: ServerSettings;
  busy: boolean;
  save: (patch: Patch, success: string) => Promise<boolean>;
}>();

const jellyfin = reactive({ url: props.settings.jellyfinUrl ?? "", apiKey: "" });
const scenes = reactive({ videoQuality: props.settings.videoQuality, sceneLeadIn: props.settings.sceneLeadIn, sceneLeadOut: props.settings.sceneLeadOut, watchForEveryone: props.settings.watchForEveryone });
const tmdbApiKey = ref("");
const tmdbLanguage = ref(props.settings.tmdbLanguage);
const jimakuApiKey = ref("");
const deeplApiKey = ref("");
/** Zählt gespeicherte Schlüssel, damit der Verbrauch danach neu geladen wird */
const deeplKeyVersion = ref(0);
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
  if (Object.keys(patch).some((key) => key.startsWith("jellyfin"))) Object.assign(jellyfin, { url: settings.jellyfinUrl ?? "", apiKey: "" });
  if ("tmdbApiKey" in patch) tmdbApiKey.value = "";
  if ("tmdbLanguage" in patch) tmdbLanguage.value = settings.tmdbLanguage;
  if ("jimakuApiKey" in patch) jimakuApiKey.value = "";
  if ("deeplApiKey" in patch) {
    deeplApiKey.value = "";
    deeplKeyVersion.value++;
  }
  if (Object.keys(patch).some((key) => key.startsWith("bookorbit"))) Object.assign(bookorbit, { url: settings.bookorbitUrl ?? "", apiKey: "" });
  if (Object.keys(patch).some((key) => key.startsWith("oidc"))) Object.assign(oidc, oidcFields());
  if (Object.keys(patch).some((key) => key.startsWith("openSubtitles"))) {
    Object.assign(openSubtitles, { apiKey: "", username: settings.openSubtitlesUsername ?? "", password: "" });
  }
}

const jellyfinLocked = computed(() => props.settings.locked.some((key) => key.startsWith("jellyfin")));

const saveJellyfin = () =>
  store(
    {
      ...(isLocked("jellyfinUrl") ? {} : { jellyfinUrl: jellyfin.url }),
      ...(jellyfin.apiKey.trim() ? { jellyfinApiKey: jellyfin.apiKey } : {}),
    },
    t("Jellyfin settings saved."),
  );

const saveTmdb = () =>
  store(
    {
      ...(isLocked("tmdbLanguage") ? {} : { tmdbLanguage: tmdbLanguage.value }),
      ...(tmdbApiKey.value.trim() ? { tmdbApiKey: tmdbApiKey.value } : {}),
    },
    t("TMDB settings saved."),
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
    t("OpenSubtitles settings saved."),
  );
}

const removeOpenSubtitles = () =>
  store({ openSubtitlesApiKey: null, openSubtitlesUsername: null, openSubtitlesPassword: null }, t("OpenSubtitles removed."));

const bookorbitLocked = computed(() => props.settings.locked.some((key) => key.startsWith("bookorbit")));

const saveBookorbit = () =>
  store(
    {
      ...(isLocked("bookorbitUrl") ? {} : { bookorbitUrl: bookorbit.url }),
      ...(bookorbit.apiKey.trim() ? { bookorbitApiKey: bookorbit.apiKey } : {}),
    },
    t("BookOrbit settings saved."),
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
  return store(Object.fromEntries(open) as Patch, t("Sign-in settings saved."));
}

const removeOidc = () =>
  store(
    { oidcIssuer: null, oidcClientId: null, oidcClientSecret: null, oidcName: null, oidcAllowSignUp: null, ...(isLocked("publicUrl") ? {} : { publicUrl: null }) },
    t("Sign-in provider removed."),
  );
</script>

<template>
  <template v-if="tab === 'media'">
    <section class="card">
      <h2>Jellyfin</h2>
      <p class="muted">
        {{ t("Import episodes, watch scenes and sign in with Jellyfin. Leave the URL empty to turn it off.") }}
        {{ settings.jellyfinApiKeySet ? t("An API key is set.") : t("No API key set.") }}
      </p>
      <p v-if="settings.jellyfinAccount" class="muted">
        <TextWith text="Still connected through the Jellyfin account {bold}. This sign-in ends as soon as another Watchabulary signs in with the same account. An API key does not have this problem and replaces it."><template #bold><strong>{{ settings.jellyfinAccount }}</strong></template></TextWith>
      </p>
      <p class="muted">
        {{ t("Create a key in the Jellyfin dashboard under “API Keys”. Imports, images and scenes use it for everyone. It can see all libraries. Users without admin rights only get what is in Watchabulary.") }}
      </p>
      <form class="stack" @submit.prevent="saveJellyfin">
        <label>
          {{ t("Server URL") }}
          <input v-model="jellyfin.url" type="url" placeholder="https://jellyfin.example.org" :disabled="isLocked('jellyfinUrl')" />
        </label>
        <label>
          {{ t("API key") }}
          <input
            v-model="jellyfin.apiKey"
            type="password"
            autocomplete="off"
            :placeholder="settings.jellyfinApiKeySet ? t('Leave empty to keep the current key') : ''"
            :disabled="isLocked('jellyfinApiKey')"
          />
        </label>
        <p v-if="jellyfinLocked" class="muted hint">{{ t("Disabled fields are set by environment variables (JELLYFIN_…).") }}</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy || (isLocked('jellyfinUrl') && isLocked('jellyfinApiKey'))">{{ t("Save") }}</button>
          <button
            v-if="(settings.jellyfinApiKeySet || settings.jellyfinAccount) && !isLocked('jellyfinApiKey')"
            type="button"
            :disabled="busy"
            @click="store({ jellyfinApiKey: null }, settings.jellyfinApiKeySet ? t('Jellyfin key removed.') : t('Signed out of Jellyfin.'))"
          >
            {{ settings.jellyfinApiKeySet ? t("Remove key") : t("Sign out") }}
          </button>
        </div>
      </form>
    </section>

    <section v-if="settings.jellyfinUrl" class="card">
      <h2>{{ t("Videos") }}</h2>
      <p class="muted">{{ t("How scenes and whole episodes from Jellyfin play, for everyone. Changes apply to the next video.") }}</p>
      <form class="stack" @submit.prevent="store({ ...scenes }, t('Video settings saved.'))">
        <label>
          {{ t("Video quality") }}
          <select v-model="scenes.videoQuality">
            <option value="480p">{{ t("480p (up to 1.5 Mbit/s)") }}</option>
            <option value="720p">{{ t("720p (up to 4 Mbit/s)") }}</option>
            <option value="1080p">{{ t("1080p (up to 8 Mbit/s)") }}</option>
            <option value="original">{{ t("Original resolution (up to 40 Mbit/s)") }}</option>
          </select>
        </label>
        <p class="muted hint">{{ t("Videos are never enlarged. Higher quality needs a faster connection and more work from your Jellyfin server.") }}</p>
        <label>
          {{ t("Seconds before the line") }}
          <input v-model.number="scenes.sceneLeadIn" type="number" min="0" max="10" step="0.5" required />
        </label>
        <label>
          {{ t("Seconds after the line") }}
          <input v-model.number="scenes.sceneLeadOut" type="number" min="0" max="10" step="0.5" required />
        </label>
        <p class="muted hint">{{ t("A scene never starts before the beginning of the video or runs past its end.") }}</p>
        <label class="check">
          <input v-model="scenes.watchForEveryone" type="checkbox" />
          {{ t("Everyone may watch whole episodes and movies") }}
        </label>
        <p class="muted hint">{{ t("Otherwise only admins can, and everyone else sees just the scenes. People only ever see titles shared with them.") }}</p>
        <button type="submit" :disabled="busy">{{ t("Save") }}</button>
      </form>
    </section>

    <section class="card">
      <h2>TMDB</h2>
      <p class="muted">
        {{ t("Posters and episode images for uploaded subtitles.") }}
        {{ settings.tmdbConfigured ? t("An API key is set.") : t("No API key set.") }}
      </p>
      <form class="stack" @submit.prevent="saveTmdb">
        <label>
          {{ t("API key or read access token") }}
          <input
            v-model="tmdbApiKey"
            type="password"
            autocomplete="off"
            :placeholder="settings.tmdbConfigured ? t('Leave empty to keep the current key') : ''"
            :disabled="isLocked('tmdbApiKey')"
          />
        </label>
        <p v-if="isLocked('tmdbApiKey')" class="muted hint">{{ t("Set by the environment variable TMDB_API_KEY.") }}</p>
        <label>
          {{ t("Language") }}
          <input v-model="tmdbLanguage" placeholder="en-US" required :disabled="isLocked('tmdbLanguage')" />
        </label>
        <p v-if="isLocked('tmdbLanguage')" class="muted hint">{{ t("Set by the environment variable TMDB_LANGUAGE.") }}</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy || (isLocked('tmdbApiKey') && isLocked('tmdbLanguage'))">{{ t("Save") }}</button>
          <button
            v-if="settings.tmdbConfigured && !isLocked('tmdbApiKey')"
            type="button"
            :disabled="busy"
            @click="store({ tmdbApiKey: null }, t('TMDB key removed.'))"
          >
            {{ t("Remove key") }}
          </button>
        </div>
      </form>
    </section>

    <section class="card">
      <h2>BookOrbit</h2>
      <p class="muted">
        <TextWith text="Import books directly from your {link} library."><template #link><a href="https://github.com/bookorbit/bookorbit" target="_blank" rel="noopener noreferrer">BookOrbit</a></template></TextWith>
        {{ settings.bookorbitConfigured ? t("BookOrbit is connected.") : t("Not connected.") }}
      </p>
      <p class="muted">
        {{ t("Create a key in BookOrbit in your account settings under “API keys”: access “Read only”, and under “Extra permissions” tick “Download books”. When the key expires, enter a new one here.") }}
      </p>
      <form class="stack" @submit.prevent="saveBookorbit">
        <label>
          {{ t("Server URL") }}
          <input v-model="bookorbit.url" type="url" placeholder="https://books.example.org" required :disabled="isLocked('bookorbitUrl')" />
        </label>
        <label>
          {{ t("API key") }}
          <input
            v-model="bookorbit.apiKey"
            type="password"
            autocomplete="off"
            :required="!settings.bookorbitConfigured && !isLocked('bookorbitApiKey')"
            :placeholder="settings.bookorbitConfigured ? t('Leave empty to keep the current key') : 'bok_…'"
            :disabled="isLocked('bookorbitApiKey')"
          />
        </label>
        <p v-if="bookorbitLocked" class="muted hint">{{ t("Disabled fields are set by environment variables (BOOKORBIT_…).") }}</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy || (isLocked('bookorbitUrl') && isLocked('bookorbitApiKey'))">{{ t("Save") }}</button>
          <button
            v-if="settings.bookorbitConfigured && !bookorbitLocked"
            type="button"
            :disabled="busy"
            @click="store({ bookorbitUrl: null, bookorbitApiKey: null }, t('BookOrbit removed.'))"
          >
            {{ t("Remove") }}
          </button>
        </div>
      </form>
    </section>
  </template>

  <template v-else-if="tab === 'subtitles'">
    <section class="card">
      <h2>Jimaku</h2>
      <p class="muted">
        {{ t("Finds Japanese subtitles, mainly for anime.") }}
        {{ settings.jimakuConfigured ? t("An API key is set.") : t("No API key set.") }}
        <TextWith text="You can create a free key on your account page on {link}."><template #link><a href="https://jimaku.cc/account" target="_blank" rel="noopener noreferrer">jimaku.cc</a></template></TextWith>
      </p>
      <form class="stack" @submit.prevent="store({ jimakuApiKey }, t('Jimaku settings saved.'))">
        <label>
          {{ t("API key") }}
          <input
            v-model="jimakuApiKey"
            type="password"
            autocomplete="off"
            required
            :placeholder="settings.jimakuConfigured ? t('Enter a new key to replace the current one') : ''"
            :disabled="isLocked('jimakuApiKey')"
          />
        </label>
        <p v-if="isLocked('jimakuApiKey')" class="muted hint">{{ t("Set by the environment variable JIMAKU_API_KEY.") }}</p>
        <div v-else class="user-actions">
          <button type="submit" :disabled="busy">{{ t("Save") }}</button>
          <button v-if="settings.jimakuConfigured" type="button" :disabled="busy" @click="store({ jimakuApiKey: null }, t('Jimaku removed.'))">
            {{ t("Remove") }}
          </button>
        </div>
      </form>
    </section>

    <section class="card">
      <h2>OpenSubtitles</h2>
      <p class="muted">
        {{ t("Finds Japanese and English subtitles for episodes and movies that have none.") }}
        {{ settings.openSubtitlesConfigured ? t("An API key is set.") : t("No API key set.") }}
        <TextWith text="You can create a free key on {link}."><template #link><a href="https://www.opensubtitles.com/en/consumers" target="_blank" rel="noopener noreferrer">opensubtitles.com</a></template></TextWith>
      </p>
      <form class="stack" @submit.prevent="saveOpenSubtitles">
        <label>
          {{ t("API key") }}
          <input
            v-model="openSubtitles.apiKey"
            type="password"
            autocomplete="off"
            :required="!settings.openSubtitlesConfigured"
            :placeholder="settings.openSubtitlesConfigured ? t('Leave empty to keep the current key') : ''"
            :disabled="isLocked('openSubtitlesApiKey')"
          />
        </label>
        <p class="muted hint">{{ t("The account is optional. It raises the daily download limit.") }}</p>
        <label>
          {{ t("Username") }}
          <input v-model="openSubtitles.username" autocomplete="off" :disabled="isLocked('openSubtitlesUsername')" />
        </label>
        <label>
          {{ t("Password") }}
          <input
            v-model="openSubtitles.password"
            type="password"
            autocomplete="new-password"
            :placeholder="settings.openSubtitlesPasswordSet ? t('Leave empty to keep the current password') : ''"
            :disabled="isLocked('openSubtitlesPassword')"
          />
        </label>
        <p v-if="settings.locked.some((key) => key.startsWith('openSubtitles'))" class="muted hint">
          {{ t("Disabled fields are set by environment variables (OPENSUBTITLES_…).") }}
        </p>
        <div class="user-actions">
          <button type="submit" :disabled="busy">{{ t("Save") }}</button>
          <button
            v-if="settings.openSubtitlesConfigured && !settings.locked.some((key) => key.startsWith('openSubtitles'))"
            type="button"
            :disabled="busy"
            @click="removeOpenSubtitles"
          >
            {{ t("Remove") }}
          </button>
        </div>
      </form>
    </section>
  </template>

  <template v-else-if="tab === 'sign-in'">
    <section class="card">
      <h2>OpenID Connect</h2>
      <p class="muted">
        {{ t("Sign in with your own provider, e.g. Authentik, Keycloak or Authelia.") }}
        {{ settings.oidcConfigured ? t("A provider is set up.") : t("No provider set up.") }}
        <template v-if="authConfig.passwordLogin">{{ t("Passwords keep working unless you set the environment variable PASSWORD_LOGIN=false.") }}</template>
        <template v-else>{{ t("Password sign-in is turned off by the environment variable PASSWORD_LOGIN.") }}</template>
      </p>
      <form class="stack" @submit.prevent="saveOidc">
        <label>
          {{ t("Watchabulary URL") }}
          <input v-model="oidc.publicUrl" type="url" required :disabled="isLocked('publicUrl')" />
        </label>
        <p v-if="isLocked('publicUrl')" class="muted hint">{{ t("Set by the environment variable BASE_URL.") }}</p>
        <p class="muted hint"><TextWith text="The address you use to open Watchabulary. Enter this redirect URI in your provider: {code}"><template #code><code>{{ callbackUrl }}</code></template></TextWith></p>
        <label>
          {{ t("Issuer or configuration URL") }}
          <input v-model="oidc.issuer" type="url" placeholder="https://auth.example.org/application/o/watchabulary/" required :disabled="isLocked('oidcIssuer')" />
        </label>
        <label>
          {{ t("Client ID") }}
          <input v-model="oidc.clientId" autocomplete="off" required :disabled="isLocked('oidcClientId')" />
        </label>
        <label>
          {{ t("Client secret") }}
          <input
            v-model="oidc.clientSecret"
            type="password"
            autocomplete="new-password"
            :required="!settings.oidcClientSecretSet"
            :placeholder="settings.oidcClientSecretSet ? t('Leave empty to keep the current secret') : ''"
            :disabled="isLocked('oidcClientSecret')"
          />
        </label>
        <label>
          {{ t("Name on the sign-in button") }}
          <input v-model="oidc.name" placeholder="Authentik" maxlength="50" :disabled="isLocked('oidcName')" />
        </label>
        <label class="check">
          <input v-model="oidc.allowSignUp" type="checkbox" :disabled="isLocked('oidcAllowSignUp')" />
          {{ t("Create an account at first sign-in") }}
        </label>
        <p class="muted hint">
          {{ t("This also applies when registration is closed. An existing account with the same username is always linked automatically, including admins. Users should not be able to change their username in the provider themselves.") }}
        </p>
        <p v-if="oidcLocked" class="muted hint">{{ t("Disabled fields are set by environment variables (OIDC_…).") }}</p>
        <div class="user-actions">
          <button type="submit" :disabled="busy">{{ t("Save") }}</button>
          <button v-if="settings.oidcConfigured && !oidcLocked" type="button" :disabled="busy" @click="removeOidc">{{ t("Remove") }}</button>
        </div>
      </form>
    </section>
  </template>

  <template v-else>
    <section class="card">
      <h2>DeepL</h2>
      <p class="muted">
        {{ t("Translates the example sentence on each flashcard and shows what the word means in it. Each line is translated once and then saved. To do this, subtitle lines are sent to DeepL.") }}
      </p>
      <p class="muted">
        {{ settings.deeplConfigured ? t("An API key is set.") : t("No API key set.") }}
        <TextWith text="You can create a free key on {link}."><template #link><a href="https://www.deepl.com/en/pro#api" target="_blank" rel="noopener noreferrer">deepl.com</a></template></TextWith>
      </p>
      <DeeplUsage v-if="settings.deeplConfigured" :key="deeplKeyVersion" />
      <form class="stack" @submit.prevent="store({ deeplApiKey }, t('DeepL settings saved.'))">
        <label>
          {{ t("API key") }}
          <input
            v-model="deeplApiKey"
            type="password"
            autocomplete="off"
            required
            :placeholder="settings.deeplConfigured ? t('Enter a new key to replace the current one') : ''"
            :disabled="isLocked('deeplApiKey')"
          />
        </label>
        <p v-if="isLocked('deeplApiKey')" class="muted hint">{{ t("Set by the environment variable DEEPL_API_KEY.") }}</p>
        <div v-else class="user-actions">
          <button type="submit" :disabled="busy">{{ t("Save") }}</button>
          <button v-if="settings.deeplConfigured" type="button" :disabled="busy" @click="store({ deeplApiKey: null }, t('DeepL removed.'))">
            {{ t("Remove") }}
          </button>
        </div>
      </form>
    </section>
  </template>
</template>
