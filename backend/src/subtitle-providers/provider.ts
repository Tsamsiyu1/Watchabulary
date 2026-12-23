import type { LearningLanguage } from "../languages.js";
import type { RemoteSubtitle } from "../jellyfin/client.js";

/** Wonach gesucht wird. IDs und Titel meinen bei Folgen die Serie. */
export interface SubtitleQuery {
  language: LearningLanguage;
  type: "episode" | "movie";
  title: string;
  /** Titel in der Originalsprache, bei Anime meist japanisch */
  originalTitle: string | null;
  imdbId: string | null;
  tmdbId: string | null;
  anilistId: string | null;
  year: number | null;
  season: number | null;
  episode: number | null;
}

/** Quelle für Untertitel im Netz (Jimaku, OpenSubtitles). */
export interface SubtitleProvider {
  readonly name: string;
  /** Sprachen, in denen es hier Untertitel gibt */
  readonly languages: readonly LearningLanguage[];
  /** Stammt diese Untertitel-ID aus dieser Quelle? */
  owns(id: string): boolean;
  search(query: SubtitleQuery): Promise<RemoteSubtitle[]>;
  /** Untertitel als Text laden */
  download(id: string, language: LearningLanguage): Promise<string>;
  /** Prüft die Zugangsdaten */
  verify(): Promise<void>;
}

/** Fehler einer Quelle, den der Nutzer sehen soll. */
export class SubtitleProviderError extends Error {}
