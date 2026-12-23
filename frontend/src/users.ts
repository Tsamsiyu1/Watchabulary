import type { MessageKey } from "./i18n";

/** Benutzerverwaltung, auf Unterpunkte der Navigation verteilt. */
export const userTabs = [
  { id: "accounts", label: "Accounts" },
  { id: "new", label: "New users" },
] as const satisfies { id: string; label: MessageKey }[];
export type UserTab = (typeof userTabs)[number]["id"];
