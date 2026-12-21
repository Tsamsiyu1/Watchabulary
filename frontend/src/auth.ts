import { ref } from "vue";

import { api, ApiError, type AuthConfig, type User } from "./api/client";

/** Angemeldeter Nutzer, `null` wenn abgemeldet, `undefined` solange unbekannt. */
export const currentUser = ref<User | null | undefined>(undefined);
export const authConfig = ref<AuthConfig>({ registration: true, jellyfin: null });

export async function loadSession(): Promise<User | null> {
  if (currentUser.value !== undefined) return currentUser.value;
  authConfig.value = await api.authConfig();
  try {
    currentUser.value = await api.me();
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
    currentUser.value = null;
  }
  return currentUser.value;
}

export function setUser(user: User | null) {
  currentUser.value = user;
}

export async function logout() {
  await api.logout();
  currentUser.value = null;
}
