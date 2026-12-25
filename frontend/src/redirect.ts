import type { LocationQuery } from "vue-router";

/** Wohin es nach Anmeldung oder Einrichtung weitergeht. Nur Adressen der App selbst, keine fremden. */
export const redirectTarget = ({ redirect }: LocationQuery) =>
  typeof redirect === "string" && /^\/(?![/\\])/.test(redirect) ? redirect : "/";
