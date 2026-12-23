<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";

import { describeAccess } from "../access";
import { api, countLabel, type Access, type AdminTitle, type AdminUser, type LoginMethod } from "../api/client";
import { currentUser } from "../auth";
import AccessEditor from "./AccessEditor.vue";
import ModalDialog from "./ModalDialog.vue";

/** Konten: eine Zeile je Nutzer, alles Weitere im Fenster dahinter */
const props = defineProps<{ oidcName: string }>();

const users = ref<AdminUser[]>([]);
/** Für die Auswahl einzelner Titel beim Zugriff */
const titles = ref<AdminTitle[]>([]);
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

const formatDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const formatTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** Nach dem Abmelden ist keine Sitzung mehr da, dann zählt die letzte Anmeldung */
function lastActive(user: AdminUser) {
  const latest = [user.lastActiveAt, user.lastLoginAt].filter((at) => at !== null).sort().at(-1);
  return latest ? formatDate(latest) : "Never";
}
const loginName = (method: LoginMethod) => ({ password: "Password", oidc: props.oidcName, jellyfin: "Jellyfin" })[method];
const loginMethods = (user: AdminUser) =>
  [user.hasPassword && loginName("password"), user.oidcLinked && loginName("oidc"), user.jellyfinLinked && loginName("jellyfin")].filter(Boolean).join(", ") || "Nothing set up";
const lastLogin = (user: AdminUser) =>
  user.lastLoginAt ? `${formatTime(user.lastLoginAt)}${user.lastLoginMethod ? ` (${loginName(user.lastLoginMethod)})` : ""}` : "Never";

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
  if (await change(() => api.createUser({ ...newUser }), `Account ${newUser.username} created.`)) adding.value = false;
}

const saveAccess = (user: AdminUser, access: Access) => change(() => api.setUserAccess(user.id, access), "Access saved.");

async function setPassword(user: AdminUser) {
  const done = await change(() => api.resetUserPassword(user.id, newPassword.value), `New password set. ${user.displayName} has been signed out everywhere.`);
  if (done) newPassword.value = "";
}

const toggleAdmin = (user: AdminUser) =>
  change(() => api.setUserAdmin(user.id, !user.isAdmin), `${user.displayName} is ${user.isAdmin ? "no longer" : "now"} an admin.`);

async function remove(user: AdminUser) {
  const done = await change(() => api.deleteUser(user.id), `Account ${user.displayName} deleted.`);
  confirmingDelete.value = false;
  if (done) editedId.value = null;
}

onMounted(async () => {
  try {
    [titles.value] = await Promise.all([api.listTitles(), load()]);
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
        <h2>Accounts <small v-if="!loading" class="muted">{{ users.length }}</small></h2>
        <button type="button" @click="openAdd">Add user</button>
      </div>
      <input v-if="users.length > 8" v-model="search" type="search" placeholder="Search users" aria-label="Search users" />
      <p v-if="loading" class="muted">Loading …</p>
      <table v-else-if="found.length" class="user-table">
        <thead>
          <tr>
            <th scope="col">Username</th>
            <th scope="col">Last active</th>
            <td></td>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in found" :key="user.id">
            <td>
              <strong>{{ user.displayName }}</strong>
              <span v-if="user.isAdmin" class="badge">Admin</span>
              <span v-if="user.id === currentUser?.id" class="badge">You</span>
            </td>
            <td class="muted">{{ lastActive(user) }}</td>
            <td><button type="button" :aria-label="`Edit ${user.displayName}`" @click="edit(user)">Edit</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="users.length" class="muted">No user found.</p>
    </section>

    <ModalDialog v-if="adding" title="Add user" small @close="close">
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <form class="stack" @submit.prevent="add">
        <label>
          Username
          <input v-model="newUser.username" autocomplete="off" minlength="3" maxlength="32" required autofocus />
        </label>
        <label>
          Password (at least 8 characters)
          <input v-model="newUser.password" type="password" autocomplete="new-password" minlength="8" required />
        </label>
        <label class="check">
          <input v-model="newUser.isAdmin" type="checkbox" />
          Admin
        </label>
        <p class="muted hint">Starts with the access set under “New users”.</p>
        <button type="submit" class="primary" :disabled="busy">Add user</button>
      </form>
    </ModalDialog>

    <ModalDialog v-if="edited" :key="edited.id" :title="edited.displayName" @close="close">
      <div class="modal-status">
        <p v-if="message" class="success" role="status">{{ message }}</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </div>
      <dl class="user-facts muted">
        <dt>Last sign-in</dt>
        <dd>{{ lastLogin(edited) }}</dd>
        <dt>Signs in with</dt>
        <dd>{{ loginMethods(edited) }}</dd>
        <dt>Last active</dt>
        <dd>{{ lastActive(edited) }}</dd>
        <dt>Joined</dt>
        <dd>{{ formatDate(edited.createdAt) }}</dd>
        <dt>Learning</dt>
        <dd>{{ countLabel(edited.words, "word") }}</dd>
        <dt>Access</dt>
        <dd v-if="edited.isAdmin">Everything, as an admin</dd>
        <dd v-else>{{ describeAccess(edited.access) }} ({{ edited.access.visibleTitles }} of {{ countLabel(titles.length, "title") }})</dd>
      </dl>

      <p v-if="isSelf" class="muted">
        This is your account. Change your password under <RouterLink :to="{ name: 'account' }">Account</RouterLink>.
      </p>
      <template v-else>
        <template v-if="!edited.isAdmin">
          <h3>Access</h3>
          <AccessEditor :access="edited.access" :titles="titles" :busy="busy" @save="saveAccess(edited, $event)" />
        </template>

        <h3>New password</h3>
        <form class="stack" @submit.prevent="setPassword(edited)">
          <label>
            At least 8 characters. Signs {{ edited.displayName }} out everywhere.
            <input v-model="newPassword" type="password" autocomplete="new-password" minlength="8" required />
          </label>
          <button type="submit" :disabled="busy">Set password</button>
        </form>

        <h3>Account</h3>
        <div class="user-actions">
          <button type="button" :disabled="busy" @click="toggleAdmin(edited)">{{ edited.isAdmin ? "Remove admin" : "Make admin" }}</button>
          <button type="button" class="danger" :disabled="busy" @click="confirmingDelete = true">Delete account</button>
        </div>

        <ModalDialog v-if="confirmingDelete" :title="`Delete ${edited.displayName}?`" small @close="confirmingDelete = false">
          <p>
            The account and its learning progress ({{ countLabel(edited.words, "word") }}) will be deleted for good. This cannot be undone.
          </p>
          <div class="user-actions">
            <button type="button" autofocus @click="confirmingDelete = false">Cancel</button>
            <button type="button" class="danger" :disabled="busy" @click="remove(edited)">Delete for good</button>
          </div>
        </ModalDialog>
      </template>
    </ModalDialog>
  </div>
</template>
