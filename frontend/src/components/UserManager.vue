<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";

import { describeAccess } from "../access";
import { api, countLabel, type Access, type AdminLibrary, type AdminTitle, type AdminUser, type LoginMethod } from "../api/client";
import { currentUser } from "../auth";
import AccessEditor from "./AccessEditor.vue";
import ModalDialog from "./ModalDialog.vue";
import TextWith from "./TextWith.vue";
import { formatDate, t } from "../i18n";

/** Konten: eine Zeile je Nutzer, alles Weitere im Fenster dahinter */
const props = defineProps<{ oidcName: string }>();

const users = ref<AdminUser[]>([]);
/** Für die Auswahl einzelner Titel beim Zugriff */
const titles = ref<AdminTitle[]>([]);
const libraries = ref<AdminLibrary[]>([]);
const loading = ref(true);
const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const search = ref("");

const editedId = ref<number | null>(null);
const edited = computed(() => users.value.find((user) => user.id === editedId.value) ?? null);
const isSelf = computed(() => edited.value?.id === currentUser.value?.id);
const adding = ref(false);
const confirmingDelete = ref(false);
const newUser = reactive({ username: "", password: "", isAdmin: false });
const newPassword = ref("");

const found = computed(() => {
  const wanted = search.value.trim().toLowerCase();
  return users.value.filter((user) => user.displayName.toLowerCase().includes(wanted)).sort((a, b) => a.displayName.localeCompare(b.displayName));
});

const formatDay = (iso: string) => formatDate(iso, { day: "numeric", month: "short", year: "numeric" });
const formatTime = (iso: string) =>
  formatDate(iso, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** Nach dem Abmelden ist keine Sitzung mehr da, dann zählt die letzte Anmeldung */
function lastActive(user: AdminUser) {
  const latest = [user.lastActiveAt, user.lastLoginAt].filter((at) => at !== null).sort().at(-1);
  return latest ? formatDay(latest) : t("Never");
}
const loginName = (method: LoginMethod) => ({ password: t("Password"), oidc: props.oidcName, jellyfin: "Jellyfin" })[method];
const loginMethods = (user: AdminUser) =>
  [user.hasPassword && loginName("password"), user.oidcLinked && loginName("oidc"), user.jellyfinLinked && loginName("jellyfin")].filter(Boolean).join(", ") || t("Nothing set up");
const lastLogin = (user: AdminUser) =>
  user.lastLoginAt ? `${formatTime(user.lastLoginAt)}${user.lastLoginMethod ? ` (${loginName(user.lastLoginMethod)})` : ""}` : t("Never");

const load = async () => {
  users.value = await api.listUsers();
};

/** Führt eine Aktion aus und lädt danach die Liste neu. Die Meldung steht im offenen Fenster, sonst über der Liste. */
async function change(action: () => Promise<unknown>, success: string): Promise<boolean> {
  message.value = null;
  error.value = null;
  busy.value = true;
  try {
    await action();
    await load();
    message.value = success;
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    busy.value = false;
  }
}

function clear() {
  message.value = null;
  error.value = null;
  newPassword.value = "";
}

function edit(user: AdminUser) {
  clear();
  editedId.value = user.id;
}

function openAdd() {
  clear();
  Object.assign(newUser, { username: "", password: "", isAdmin: false });
  adding.value = true;
}

function close() {
  clear();
  editedId.value = null;
  adding.value = false;
}

async function add() {
  if (await change(() => api.createUser({ ...newUser }), t("Account {username} created.", { username: newUser.username }))) adding.value = false;
}

const saveAccess = (user: AdminUser, access: Access) => change(() => api.setUserAccess(user.id, access), t("Access saved."));

async function setPassword(user: AdminUser) {
  const done = await change(() => api.resetUserPassword(user.id, newPassword.value), t("New password set. {name} has been signed out everywhere.", { name: user.displayName }));
  if (done) newPassword.value = "";
}

const toggleAdmin = (user: AdminUser) =>
  change(() => api.setUserAdmin(user.id, !user.isAdmin), user.isAdmin ? t("{name} is no longer an admin.", { name: user.displayName }) : t("{name} is now an admin.", { name: user.displayName }));

async function remove(user: AdminUser) {
  const done = await change(() => api.deleteUser(user.id), t("Account {name} deleted.", { name: user.displayName }));
  confirmingDelete.value = false;
  if (done) editedId.value = null;
}

onMounted(async () => {
  try {
    [titles.value, libraries.value] = await Promise.all([api.listTitles(), api.listLibraries(), load()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="import-section">
    <template v-if="!edited && !adding">
      <p v-if="message" class="success" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </template>

    <section class="card">
      <div class="user-bar">
        <h2>{{ t("Accounts") }} <small v-if="!loading" class="muted">{{ users.length }}</small></h2>
        <button type="button" @click="openAdd">{{ t("Add user") }}</button>
      </div>
      <input v-if="users.length > 8" v-model="search" type="search" :placeholder="t('Search users')" :aria-label="t('Search users')" />
      <p v-if="loading" class="muted">{{ t("Loading …") }}</p>
      <table v-else-if="found.length" class="user-table">
        <thead>
          <tr>
            <th scope="col">{{ t("Username") }}</th>
            <th scope="col">{{ t("Last active") }}</th>
            <td></td>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in found" :key="user.id">
            <td>
              <strong>{{ user.displayName }}</strong>
              <span v-if="user.isAdmin" class="badge">{{ t("Admin") }}</span>
              <span v-if="user.id === currentUser?.id" class="badge">{{ t("You") }}</span>
            </td>
            <td class="muted">{{ lastActive(user) }}</td>
            <td><button type="button" :aria-label="t('Edit {name}', { name: user.displayName })" @click="edit(user)">{{ t("Edit") }}</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="users.length" class="muted">{{ t("No user found.") }}</p>
    </section>

    <ModalDialog v-if="adding" :title="t('Add user')" small @close="close">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <form class="stack" @submit.prevent="add">
        <label>
          {{ t("Username") }}
          <input v-model="newUser.username" autocomplete="off" minlength="3" maxlength="32" required autofocus />
        </label>
        <label>
          {{ t("Password (at least 8 characters)") }}
          <input v-model="newUser.password" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <label class="check">
          <input v-model="newUser.isAdmin" type="checkbox" />
          {{ t("Admin") }}
        </label>
        <p class="muted hint">{{ t("Starts with the access set under “New users”.") }}</p>
        <button type="submit" class="primary" :disabled="busy">{{ t("Add user") }}</button>
      </form>
    </ModalDialog>

    <ModalDialog v-if="edited" :key="edited.id" :title="edited.displayName" @close="close">
      <div class="modal-status">
        <p v-if="message" class="success" role="status">{{ message }}</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </div>
      <dl class="user-facts muted">
        <dt>{{ t("Last sign-in") }}</dt>
        <dd>{{ lastLogin(edited) }}</dd>
        <dt>{{ t("Signs in with") }}</dt>
        <dd>{{ loginMethods(edited) }}</dd>
        <dt>{{ t("Last active") }}</dt>
        <dd>{{ lastActive(edited) }}</dd>
        <dt>{{ t("Joined") }}</dt>
        <dd>{{ formatDay(edited.createdAt) }}</dd>
        <dt>{{ t("Learning##language") }}</dt>
        <dd>{{ countLabel(edited.words, "word") }}</dd>
        <dt>{{ t("Access") }}</dt>
        <dd v-if="edited.isAdmin">{{ t("Everything, as an admin") }}</dd>
        <dd v-else>{{ t("{access} ({visible} of {n} title)|{access} ({visible} of {n} titles)", { access: describeAccess(edited.access, libraries), visible: edited.access.visibleTitles, n: titles.length }) }}</dd>
      </dl>

      <p v-if="isSelf" class="muted">
        <TextWith text="This is your account. Change your password under {link}."><template #link><RouterLink :to="{ name: 'account' }">{{ t("Account") }}</RouterLink></template></TextWith>
      </p>
      <template v-else>
        <template v-if="!edited.isAdmin">
          <h3>{{ t("Access") }}</h3>
          <AccessEditor :access="edited.access" :titles="titles" :libraries="libraries" :busy="busy" @save="saveAccess(edited, $event)" />
        </template>

        <h3>{{ t("New password") }}</h3>
        <form class="stack" @submit.prevent="setPassword(edited)">
          <label>
            {{ t("At least 8 characters. Signs {name} out everywhere.", { name: edited.displayName }) }}
            <input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" required />
          </label>
          <button type="submit" :disabled="busy">{{ t("Set password") }}</button>
        </form>

        <h3>{{ t("Account") }}</h3>
        <div class="user-actions">
          <button type="button" :disabled="busy" @click="toggleAdmin(edited)">{{ edited.isAdmin ? t("Remove admin") : t("Make admin") }}</button>
          <button type="button" class="danger" :disabled="busy" @click="confirmingDelete = true">{{ t("Delete account") }}</button>
        </div>

        <ModalDialog v-if="confirmingDelete" :title="t('Delete {name}?', { name: edited.displayName })" small @close="confirmingDelete = false">
          <p>
            {{ t("The account and its learning progress ({words}) will be deleted for good. This cannot be undone.", { words: countLabel(edited.words, "word") }) }}
          </p>
          <div class="user-actions">
            <button type="button" autofocus @click="confirmingDelete = false">{{ t("Cancel") }}</button>
            <button type="button" class="danger" :disabled="busy" @click="remove(edited)">{{ t("Delete for good") }}</button>
          </div>
        </ModalDialog>
      </template>
    </ModalDialog>
  </div>
</template>
