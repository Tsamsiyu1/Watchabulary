import type { Db } from "../db/index.js";
import type { JellyfinClient, JellyfinItem, JellyfinMediaSource, JellyfinSession } from "../jellyfin/client.js";
import type { LearningLanguage } from "../languages.js";
import type { ImportWith } from "../lib/language-tools.js";
import { linkMediaUnitToJellyfin, setJellyfinArtwork } from "../media/media.js";
import type { SubtitleQuery } from "../subtitle-providers/provider.js";
import { importSubtitles, type ImportSubtitlesInput, type ImportSubtitlesResult } from "./import-subtitles.js";

export interface JellyfinImport {
  item: JellyfinItem;
  source: JellyfinMediaSource;
  /** Inhalt der Untertiteldatei */
  content: string;
  language: LearningLanguage;
  media: ImportSubtitlesInput["media"];
  replace?: boolean;
}

/** Importiert die Untertitel einer Folge oder eines Films und verknüpft sie mit dem Video und den Bildern in Jellyfin. */
export async function importJellyfinItem(
  db: Db,
  importWith: ImportWith,
  { item, source, content, language, media, replace }: JellyfinImport,
  onNewWords?: Parameters<ImportWith>[2],
): Promise<ImportSubtitlesResult> {
  const isMovie = item.type === "Movie";
  const result = await importWith(
    language,
    ({ tokenizer, dictionary }) =>
      importSubtitles(db, tokenizer, dictionary, {
        content,
        media,
        unit: {
          type: isMovie ? "movie" : "episode",
          season: isMovie ? null : item.season,
          number: isMovie ? null : item.episode,
          title: isMovie ? null : item.name,
        },
        replace,
      }),
    onNewWords,
  );
  await linkMediaUnitToJellyfin(db, result.mediaUnitId, item.id, source.id);
  await setJellyfinArtwork(db, result.mediaUnitId, {
    mediaItemId: isMovie ? item.id : item.seriesId,
    seasonId: isMovie ? null : item.seasonId,
  });
  return result;
}

/** Wonach die Untertitelquellen zu diesem Video suchen sollen */
export async function subtitleQueryFor(client: JellyfinClient, session: JellyfinSession, item: JellyfinItem, language: LearningLanguage): Promise<SubtitleQuery> {
  const isEpisode = item.type === "Episode";
  const work = isEpisode ? item.seriesId && (await client.item(session, item.seriesId)) : item;
  return {
    language,
    type: isEpisode ? "episode" : "movie",
    title: (isEpisode ? item.seriesName : item.name) ?? "",
    originalTitle: (work && work.originalTitle) || null,
    imdbId: (work && work.imdbId) || null,
    tmdbId: (work && work.tmdbId) || null,
    anilistId: (work && work.anilistId) || null,
    year: isEpisode ? null : item.year,
    season: item.season,
    episode: item.episode,
  };
}
