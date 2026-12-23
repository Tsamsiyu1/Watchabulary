import type { ReviewCard } from "./api/client";

/** Lesung der Vorderseite. Eine gebeugte Form hat keine eigene, gespeichert ist nur die der Grundform. */
export const readingOf = (card: ReviewCard) => (card.text === card.baseForm ? card.reading : null);
