/** Bild aus der Buchdatei */
export interface BookCover {
  contentType: string;
  data: Uint8Array;
}

export interface BookChapter {
  /** Überschrift aus Inhaltsverzeichnis oder Text, sonst null */
  title: string | null;
  sentences: string[];
}

export interface Book {
  title: string | null;
  author: string | null;
  cover: BookCover | null;
  chapters: BookChapter[];
  /** Lesungen aus den Furigana des Buchs, z. B. 目暮 → めぐれ */
  readings: Map<string, string>;
}

/** Textabschnitt der Datei, bevor daraus Kapitel werden */
export interface BookSection {
  title: string | null;
  blocks: TextBlock[];
}

/** Absatz oder Überschrift */
export interface TextBlock {
  text: string;
  heading: boolean;
  /** Zeichen, die in Verweisen stehen. Daran ist ein Inhaltsverzeichnis im Text zu erkennen. */
  linked: number;
  /** IDs an oder vor diesem Absatz, auf die ein Inhaltsverzeichnis zeigen kann */
  anchors: string[];
  /** Davor beginnt eine neue Seite (nur MOBI) */
  pageBreak: boolean;
}

/** Die Datei ist kein lesbares Buch. Die Meldung ist für den Nutzer. */
export class BookFileError extends Error {}
