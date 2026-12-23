import type { Stage } from "./api/client";
import type { MessageKey } from "./i18n";

/** Namen der Lernstufen an einzelnen Wörtern */
export const stageLabels: Record<Stage, MessageKey> = {
  new: "new",
  planned: "in progress",
  learning: "currently learning",
  learned: "learned",
  ignored: "ignored",
};

/** Knopf, der nur die Karten daraus abfragt */
export const reviewLabels = {
  series: "Review this series",
  season: "Review this season",
  book: "Review this book",
  episode: "Review this episode",
  movie: "Review this movie",
  chapter: "Review this chapter",
} as const satisfies Record<string, MessageKey>;
