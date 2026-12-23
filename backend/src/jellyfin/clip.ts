import { JellyfinError, type JellyfinClient, type JellyfinSession } from "./client.js";
import { newPlaybackId } from "./scene.js";

/** Vor und nach der Zeile, damit kein Laut abgeschnitten wird */
const AUDIO_MARGIN_MS = 250;
/** Längere Zeilen sind meist Schilder oder falsch gesetzt */
const MAX_CLIP_MS = 20_000;
const TIMEOUT_MS = 60_000;
/** Größer ist hier kein Bild und kein Tonstück, dann stimmt die Datei nicht */
const MAX_ELEMENT_BYTES = 8 * 1024 * 1024;

export interface ClipRequest {
  itemId: string;
  mediaSourceId: string;
  /** Tonspur in der Lernsprache, null = die Standardspur */
  audioIndex: number | null;
  /** Untertitelzeile in Millisekunden */
  startTime: number;
  endTime: number;
  audio: boolean;
  image: boolean;
}

export interface Clip {
  /** MP3 */
  audio: Buffer | null;
  /** JPEG */
  image: Buffer | null;
}

/**
 * Ton und ein Bild zu einer Untertitelzeile. Umwandeln muss das Jellyfin, der Server bringt kein ffmpeg mit. Dessen
 * Adresse nur für Ton (/Audio/…) nimmt immer die Standardspur, bei Anime also oft die Synchronfassung. Deshalb kommt beides
 * aus einem kleinen Video, das aus einzelnen JPEG-Bildern und MP3 besteht, und nur dessen Anfang wird gelesen.
 */
export async function loadClip(client: JellyfinClient, session: JellyfinSession, deviceId: string, request: ClipRequest, signal?: AbortSignal): Promise<Clip> {
  const middle = (request.startTime + request.endTime) / 2;
  const from = Math.max(0, Math.round(request.audio ? request.startTime - AUDIO_MARGIN_MS : middle));
  const duration = Math.min(MAX_CLIP_MS, request.endTime + AUDIO_MARGIN_MS - from);
  const imageAt = Math.min(middle - from, duration);

  const playSessionId = newPlaybackId();
  const query = new URLSearchParams({
    MediaSourceId: request.mediaSourceId,
    DeviceId: deviceId,
    PlaySessionId: playSessionId,
    StartTimeTicks: String(from * 10_000),
    VideoCodec: "mjpeg",
    VideoBitRate: "2000000",
    MaxWidth: "640",
    MaxHeight: "360",
    MaxFramerate: "4",
    AudioCodec: "mp3",
    AudioBitRate: "64000",
    AudioChannels: "1",
    TranscodingMaxAudioChannels: "1",
    SubtitleMethod: "Drop",
    EnableAutoStreamCopy: "false",
  });
  if (request.audioIndex !== null) query.set("AudioStreamIndex", String(request.audioIndex));

  const abort = new AbortController();
  const signals = [abort.signal, AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])];
  try {
    const response = await client.fetchRaw(session, `/Videos/${encodeURIComponent(request.itemId)}/stream.mkv?${query}`, { signal: AbortSignal.any(signals) });
    if (!response.ok || !response.body) throw new JellyfinError(`Jellyfin could not prepare the scene (${response.status})`);

    const sound: Buffer[] = [];
    let image: { data: Buffer; distance: number } | null = null;
    let soundDone = !request.audio;
    let imageDone = !request.image;
    for await (const { type, time, data } of matroskaFrames(response.body)) {
      if (type === "audio" && !soundDone) {
        if (time < duration) sound.push(data);
        else soundDone = true;
      }
      if (type === "video" && !imageDone) {
        const distance = Math.abs(time - imageAt);
        if (!image || distance < image.distance) image = { data, distance };
        imageDone = time >= imageAt;
      }
      if (soundDone && imageDone) break;
    }
    return { audio: sound.length ? Buffer.concat(sound) : null, image: image?.data ?? null };
  } finally {
    abort.abort();
    // Sonst wandelt Jellyfin den Rest der Folge um
    const encoding = new URLSearchParams({ deviceId, playSessionId });
    await client
      .fetchRaw(session, `/Videos/ActiveEncodings?${encoding}`, { method: "DELETE", signal: AbortSignal.timeout(10_000) })
      .then((response) => response.body?.cancel())
      .catch(() => {});
  }
}

interface Frame {
  type: "audio" | "video";
  /** Millisekunden seit Beginn, ffmpeg schreibt nie eine andere Einheit */
  time: number;
  data: Buffer;
}

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const CLUSTER_TIME = 0xe7;
const TRACKS = 0x1654ae6b;
const TRACK = 0xae;
const TRACK_NUMBER = 0xd7;
const TRACK_TYPE = 0x83;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const SIMPLE_BLOCK = 0xa3;
const CONTAINERS = new Set([SEGMENT, CLUSTER, TRACKS, TRACK, BLOCK_GROUP]);
const WANTED = new Set([CLUSTER_TIME, TRACK_NUMBER, TRACK_TYPE, BLOCK, SIMPLE_BLOCK]);

/**
 * Bilder und Tonstücke aus einem Matroska-Strom, so weit, wie sie gebraucht werden. Behälter werden nur betreten, ihre Länge
 * ist egal: Während ffmpeg noch schreibt, ist sie ohnehin unbekannt.
 */
export async function* matroskaFrames(stream: AsyncIterable<Uint8Array>): AsyncGenerator<Frame> {
  const reader = new ByteReader(stream);
  try {
    const types = new Map<number, Frame["type"]>();
    let track = 0;
    let clusterTime = 0;
    for (;;) {
      const first = await reader.read(1);
      if (!first) return;
      const id = await vint(reader, first, false);
      const size = await vint(reader, await reader.read(1), true);
      if (id === null || size === null) return;
      if (CONTAINERS.has(id)) continue;
      if (size > MAX_ELEMENT_BYTES) throw new JellyfinError("Unexpected response from Jellyfin");
      const data = await reader.read(size);
      // Mitten im Element zu Ende: Der Rest fehlt, das Bisherige gilt
      if (!data) return;
      if (!WANTED.has(id)) continue;

      if (id === TRACK_NUMBER) track = unsigned(data);
      else if (id === TRACK_TYPE) {
        const type = unsigned(data);
        if (type === 1) types.set(track, "video");
        if (type === 2) types.set(track, "audio");
      } else if (id === CLUSTER_TIME) clusterTime = unsigned(data);
      else {
        // Spurnummer (hier immer ein Byte), Zeit relativ zum Cluster, Merkmale
        const type = types.get(data[0] & 0x7f);
        if (type && data.length > 4) yield { type, time: clusterTime + data.readInt16BE(1), data: data.subarray(4) };
      }
    }
  } finally {
    await reader.close();
  }
}

const unsigned = (data: Buffer) => data.reduce((value, byte) => value * 256 + byte, 0);

/** Zahl variabler Länge: Die führenden Nullen des ersten Bytes sagen, wie viele noch folgen. Bei IDs gehört die Eins danach dazu. */
async function vint(reader: ByteReader, first: Buffer | null, dropMarker: boolean): Promise<number | null> {
  if (!first) return null;
  const extra = Math.clz32(first[0]) - 24;
  if (extra > 7) throw new JellyfinError("Unexpected response from Jellyfin");
  const rest = await reader.read(extra);
  if (!rest) return null;
  const head = dropMarker ? first[0] & (0x7f >> extra) : first[0];
  return unsigned(Buffer.concat([Buffer.from([head]), rest]));
}

class ByteReader {
  private readonly source: AsyncIterator<Uint8Array>;
  private chunks: Buffer[] = [];
  private available = 0;

  constructor(stream: AsyncIterable<Uint8Array>) {
    this.source = stream[Symbol.asyncIterator]();
  }

  /** null, wenn der Strom vorher endet */
  async read(length: number): Promise<Buffer | null> {
    while (this.available < length) {
      const { done, value } = await this.source.next();
      if (done) return null;
      this.chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      this.available += value.byteLength;
    }
    if (length === 0) return Buffer.alloc(0);
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    this.available -= length;
    this.chunks = this.available ? [all.subarray(length)] : [];
    return all.subarray(0, length);
  }

  async close() {
    await this.source.return?.();
  }
}
