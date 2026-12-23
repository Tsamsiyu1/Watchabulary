/** Benutzerverwaltung, auf Unterpunkte der Navigation verteilt. */
export const userTabs = [
  { id: "accounts", label: "Accounts" },
  { id: "new", label: "New users" },
] as const;
export type UserTab = (typeof userTabs)[number]["id"];
