/**
 * Typen für jmdict-simplified-node. Das Paket liefert nur .ts-Quellen
 * ohne .d.ts, die unter `strict` nicht kompilieren. Hier steht nur,
 * was Watchabulary davon nutzt.
 */
declare module "jmdict-simplified-node" {
  import type { Readable } from "node:stream";

  export interface Kanji {
    common: boolean;
    text: string;
    tags: string[];
  }

  export interface Kana {
    common: boolean;
    text: string;
    tags: string[];
    appliesToKanji: string[];
  }

  export interface Gloss {
    lang: string;
    text: string;
    type: string | null;
  }

  export interface Sense {
    partOfSpeech: string[];
    appliesToKanji: string[];
    appliesToKana: string[];
    field: string[];
    dialect: string[];
    misc: string[];
    info: string[];
    gloss: Gloss[];
  }

  export interface Word {
    id: string;
    kanji: Kanji[];
    kana: Kana[];
    sense: Sense[];
  }

  /** Eintrag aus JMnedict (Namenswörterbuch) */
  export interface NameEntry {
    id: string;
    kanji: { text: string; tags: string[] }[];
    kana: { text: string; tags: string[]; appliesToKanji: string[] }[];
    translation: {
      type: string[];
      translation: { lang: string; text: string }[];
    }[];
  }

  export interface LevelDb {
    createValueStream(options: {
      gte?: string;
      lt?: string;
      limit?: number;
      valueAsBuffer?: boolean;
    }): Readable;
    close(): Promise<void>;
  }

  export function setup(
    dbpath: string,
    filename?: string,
    verbose?: boolean,
  ): Promise<{ db: LevelDb; dictDate: string; version: string }>;

  export function idsToWords(db: LevelDb, ids: string[]): Promise<Word[]>;
}
