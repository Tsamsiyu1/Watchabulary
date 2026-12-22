import { useRouter } from "vue-router";

import { logout } from "./auth";
import { showBadge } from "./install";
import { turnOffReminder } from "./reminder";

/** Abmelden, aus der Kopfzeile und auf dem Handy von der Kontoseite */
export function useSignOut() {
  const router = useRouter();
  return async () => {
    // Auf einem abgemeldeten Gerät soll niemand mehr erinnert werden. Klappt das nicht, geht das Abmelden vor.
    await turnOffReminder().catch(() => {});
    await logout();
    showBadge(0);
    router.push({ name: "login" });
  };
}
