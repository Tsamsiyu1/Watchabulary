import type { JellyfinClient, JellyfinItem, JellyfinMediaSource } from "../../src/jellyfin/client.js";

export const SERIES_ID = "a".repeat(32);
export const EPISODE_ID = "b".repeat(32);
export const MOVIE_ID = "c".repeat(32);

const episode: JellyfinItem = {
  id: EPISODE_ID,
  name: "Der Fall",
  type: "Episode",
  year: 1996,
  seriesName: "Detektiv Conan",
  season: 1,
  episode: 3,
  hasImage: true,
  seriesId: SERIES_ID,
  seasonId: "e".repeat(32),
};

const sources: JellyfinMediaSource[] = [
  {
    id: EPISODE_ID,
    name: "Conan S01E03.mkv",
    japaneseAudioIndex: 1,
    subtitles: [
      { index: 3, language: "jpn", title: "Japanisch (ASS)", codec: "ass", external: false, isDefault: true, textBased: true },
      { index: 4, language: "jpn", title: "Japanisch (PGS)", codec: "pgssub", external: false, isDefault: false, textBased: false },
    ],
  },
];

const ass = `[Script Info]
ScriptType: v4.00+

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,パンを食べました。
`;

/**
 * Jellyfin-Attrappe: akzeptiert anna / jellypass, kennt eine Serie mit einer
 * Folge und merkt sich alle rohen Anfragen (für den Video-Proxy).
 */
export function createFakeJellyfin() {
  const rawCalls: { path: string; token: string }[] = [];
  const client: JellyfinClient = {
    url: "https://jellyfin.test",
    async authenticate(username, password) {
      return username === "anna" && password === "jellypass"
        ? { userId: "jf-anna-id", userName: "anna", accessToken: "token-anna" }
        : null;
    },
    async searchLibrary(_session, search) {
      const series: JellyfinItem = { ...episode, id: SERIES_ID, name: "Detektiv Conan", type: "Series", seriesName: null, season: null, episode: null, seriesId: null, seasonId: null };
      return [series].filter((item) => item.name.includes(search));
    },
    async episodes(_session, seriesId) {
      return seriesId === SERIES_ID ? [episode] : [];
    },
    async item(_session, itemId) {
      return itemId === EPISODE_ID ? episode : null;
    },
    async mediaSources(_session, itemId) {
      return itemId === EPISODE_ID ? sources : [];
    },
    async subtitle(_session, _itemId, _sourceId, track) {
      if (!track.textBased) throw new Error("Bild-Untertitel");
      return ass;
    },
    async fetchRaw(session, path) {
      rawCalls.push({ path, token: session.accessToken });
      if (path.includes("master.m3u8")) {
        return new Response("#EXTM3U\nmain.m3u8?DeviceId=x\n", { headers: { "content-type": "application/x-mpegURL" } });
      }
      return new Response("segment", { headers: { "content-type": "video/mp2t" } });
    },
  };
  return { client, rawCalls };
}
