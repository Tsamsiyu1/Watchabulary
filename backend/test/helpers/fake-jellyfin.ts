import type { JellyfinClient, JellyfinSession, JellyfinItem, JellyfinMediaSource } from "../../src/jellyfin/client.js";

/** Gemeinsamer Zugang, wie ihn die Server-Einstellungen liefern */
export const SHARED_SESSION: JellyfinSession = { userId: "jf-anna-id", accessToken: "token-anna" };
export const SERIES_ID = "a".repeat(32);
export const EPISODE_ID = "b".repeat(32);
export const MOVIE_ID = "c".repeat(32);
export const REMOTE_SUBTITLE = `${"f".repeat(32)}_srt-jpn-1`;
export const REMOTE_SUBTITLE_ENGLISH = `${"f".repeat(32)}_srt-jpn-2`;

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
  imdbId: null,
  tmdbId: null,
  anilistId: null,
  originalTitle: null,
  officialRating: null,
};

const sources: JellyfinMediaSource[] = [
  {
    id: EPISODE_ID,
    name: "Conan S01E03.mkv",
    audioIndex: 1,
    subtitles: [
      { index: 3, language: "jpn", title: "Japanisch (ASS)", codec: "ass", external: false, isDefault: true, textBased: true, inLanguage: true },
      { index: 4, language: "jpn", title: "Japanisch (PGS)", codec: "pgssub", external: false, isDefault: false, textBased: false, inLanguage: true },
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
 * `clip` ist die Antwort auf /Videos/{id}/stream.mkv, null = Fehler.
 */
export function createFakeJellyfin({ clip = null }: { clip?: Buffer | null } = {}) {
  const rawCalls: { path: string; token: string; method: string }[] = [];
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
      if (itemId === SERIES_ID) return { ...episode, id: SERIES_ID, type: "Series", imdbId: "tt0131179", tmdbId: "30983", originalTitle: "名探偵コナン", officialRating: "FSK-12" };
      return itemId === EPISODE_ID ? episode : null;
    },
    async mediaSources(_session, itemId) {
      return itemId === EPISODE_ID ? sources : [];
    },
    async subtitle(_session, _itemId, _sourceId, track) {
      if (!track.textBased) throw new Error("Bild-Untertitel");
      return ass;
    },
    async searchSubtitles(_session, itemId) {
      const base = { title: null, provider: "Open Subtitles", downloads: 12, hashMatch: false, hearingImpaired: false, forced: false, machineTranslated: false };
      return itemId === EPISODE_ID ? [{ ...base, id: REMOTE_SUBTITLE, name: "Conan.S01E03" }] : [];
    },
    async subtitleProviders() {
      return ["Open Subtitles"];
    },
    async remoteSubtitle(_session, subtitleId) {
      const text = subtitleId === REMOTE_SUBTITLE ? "犬が走りました。" : "The dog ran.";
      return `1\n00:00:01,000 --> 00:00:03,000\n${text}\n`;
    },
    async fetchRaw(session, path, init) {
      rawCalls.push({ path, token: session.accessToken, method: init?.method ?? "GET" });
      if (path.includes("master.m3u8")) {
        return new Response("#EXTM3U\nmain.m3u8?DeviceId=x\n", { headers: { "content-type": "application/x-mpegURL" } });
      }
      if (path.includes("main.m3u8")) {
        // 20 Stücke zu 3 Sekunden
        const parts = Array.from({ length: 20 }, (_, i) => `#EXTINF:3.000000,\nhls1/main/${i}.ts?DeviceId=x&runtimeTicks=${i * 30_000_000}`);
        return new Response(["#EXTM3U", ...parts, "#EXT-X-ENDLIST", ""].join("\n"));
      }
      if (path.includes("stream.mkv")) return clip ? new Response(new Uint8Array(clip)) : new Response(null, { status: 500 });
      return new Response("segment", { headers: { "content-type": "video/mp2t" } });
    },
  };
  return { client, rawCalls, setClip: (value: Buffer | null) => (clip = value) };
}
