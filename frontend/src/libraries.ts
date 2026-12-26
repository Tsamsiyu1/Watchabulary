import { computed, ref } from "vue";

import type { LibraryRef } from "./api/client";
import { t, type MessageKey } from "./i18n";

/** Namen der mitgelieferten Bibliotheken nach `type`, solange sie niemand umbenannt hat */
const BUILT_IN: Record<string, MessageKey> = { anime: "Anime", series: "Series", movie: "Movies", book: "Books", drama: "Drama" };

export function libraryName(library: Pick<LibraryRef, "name" | "type"> | null): string {
  if (!library) return t("No library");
  if (library.name) return library.name;
  const type = library.type ?? "";
  return BUILT_IN[type] ? t(BUILT_IN[type]) : type;
}

/** Wohin ein Import kommt: die gewählte Bibliothek, bis dahin die zur Art der Titel. undefined, solange keine geladen sind. */
export function useTargetLibrary(libraries: () => LibraryRef[], type: () => string) {
  const chosen = ref<number>();
  return computed({
    get: () => chosen.value ?? (libraries().find((library) => library.type === type()) ?? libraries()[0])?.id,
    set: (id) => (chosen.value = id),
  });
}
