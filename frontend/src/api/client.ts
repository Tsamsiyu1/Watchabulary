export type LearningMode = "form" | "lemma";
export type ProgressStatus = "new" | "learning" | "known" | "ignored";

/** Lernfortschritt (global: ein gelerntes Wort zählt überall, wo es vorkommt). */
export interface VocabularyProgress {
  total: number;
  known: number;
  mastered: number;
  learning: number;
  ignored: number;
  new: number;
  learned: number;
  percent: number;
}

export interface MediaUnit {
  id: number;
  mediaId: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
  subtitleCount: number;
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
  artwork: { thumbUrl: string | null; seasonPosterUrl: string | null };
  progress?: VocabularyProgress;
}

export interface Media {
  id: number;
  title: string;
  type: string;
  language: string;
  artwork: { posterUrl: string | null; backdropUrl: string | null };
  tmdbType: string | null;
  tmdbId: number | null;
  progress: VocabularyProgress;
  units: (MediaUnit & { progress: VocabularyProgress })[];
}

export interface VocabularyItem {
  kind: LearningMode;
  id: number;
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  grammar: string | null;
  meanings: string[];
  forms: string[];
  occurrenceCount: number;
  firstStartTime: number;
  firstSubtitleId: number;
  status: ProgressStatus;
  /** JLPT-Stufe (5 = N5 … 1 = N1) */
  jlpt: number | null;
}

export interface JlptLevelStats {
  level: number;
  listTotal: number;
  inMedia: number;
  learned: number;
  learning: number;
}

export interface Occurrence {
  subtitleId: number;
  startTime: number;
  endTime: number;
  text: string;
  surface: string;
  positionStart: number;
  positionEnd: number;
}

export interface ContextLine {
  id: number;
  startTime: number;
  endTime: number;
  text: string;
}

export interface ImportResult {
  mediaId: number;
  mediaUnitId: number;
  subtitleCount: number;
  occurrenceCount: number;
  newLemmaCount: number;
  formCount: number;
}

export type Rating = "again" | "hard" | "good" | "easy";

export interface ReviewCounts {
  new: number;
  learning: number;
  review: number;
  nextDueAt: string | null;
}

export interface ReviewExample {
  mediaUnitId: number;
  source: string;
  subtitleId: number;
  startTime: number;
  text: string;
  positionStart: number;
  positionEnd: number;
  endTime: number;
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
}

export interface ReviewCard {
  progressId: number;
  kind: LearningMode;
  state: "new" | "learning" | "review" | "relearning";
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  grammar: string | null;
  meanings: string[];
  jlpt: number | null;
  examples: ReviewExample[];
  intervals: Record<Rating, string>;
}

export interface Settings {
  learningMode: LearningMode;
  newCardsPerDay: number;
}

/** Vom Admin änderbare Einstellungen, "locked" = per Umgebungsvariable gesetzt */
export interface ServerSettings {
  allowRegistration: boolean;
  jellyfinUrl: string | null;
  tmdbConfigured: boolean;
  tmdbLanguage: string;
  locked: string[];
}

export interface AdminUser {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  createdAt: string;
  lastActiveAt: string | null;
  /** Wörter mit Lernstand */
  words: number;
  hasPassword: boolean;
  jellyfinLinked: boolean;
}

/**
 * Beginn des Lerntags wie in Anki: 4 Uhr morgens Ortszeit.
 * Wer nach Mitternacht noch lernt, zählt zum Vortag.
 */
export function learningDayStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(4, 0, 0, 0);
  if (now < start) start.setDate(start.getDate() - 1);
  return start;
}

const reviewQuery = (mediaUnitId?: number | null) => {
  const params = new URLSearchParams({ dayStart: learningDayStart().toISOString() });
  if (mediaUnitId) params.set("mediaUnitId", String(mediaUnitId));
  return params.toString();
};

export interface JellyfinItem {
  id: string;
  name: string;
  type: "Series" | "Movie" | "Episode" | string;
  year: number | null;
  seriesName: string | null;
  season: number | null;
  episode: number | null;
  hasImage: boolean;
  /** Nur bei Folgen: schon importiert? */
  mediaUnitId?: number | null;
}

export interface JellyfinSubtitleTrack {
  index: number;
  language: string | null;
  title: string;
  codec: string;
  external: boolean;
  isDefault: boolean;
  textBased: boolean;
}

export interface JellyfinMediaSource {
  id: string;
  name: string;
  subtitles: JellyfinSubtitleTrack[];
  japaneseAudioIndex: number | null;
}

/** Was der Player abspielen soll: ein Jellyfin-Video, optional nur eine Szene. */
export interface SceneRequest {
  itemId: string;
  mediaSourceId: string | null;
  title: string;
  /** Millisekunden; leer = ganze Folge von vorn */
  startTime?: number;
  endTime?: number;
  /** Untertitelzeile, die unter dem Video steht */
  text?: string;
}

export const jellyfinImageUrl = (itemId: string) => `/api/jellyfin/items/${itemId}/image`;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Wird aufgerufen, wenn die Sitzung abgelaufen ist (401 außerhalb von /api/auth). */
let unauthorizedHandler: () => void = () => {};
export function onUnauthorized(handler: () => void) {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  if (response.status === 204) return undefined as T;

  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith("/api/auth/")) unauthorizedHandler();
  if (!response.ok) {
    throw new ApiError(body.error ?? `Error ${response.status}`, response.status, body);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  getSettings: () => request<Settings>("/api/settings"),
  saveSettings: (settings: Partial<Settings>) => request<Settings>("/api/settings", json("PUT", settings)),

  serverSettings: () => request<ServerSettings>("/api/admin/settings"),
  saveServerSettings: (
    patch: Partial<Pick<ServerSettings, "allowRegistration" | "jellyfinUrl" | "tmdbLanguage">> & { tmdbApiKey?: string | null },
  ) => request<ServerSettings>("/api/admin/settings", json("PUT", patch)),
  listUsers: () => request<AdminUser[]>("/api/admin/users"),
  createUser: (user: { username: string; password: string; isAdmin: boolean }) =>
    request<{ id: number }>("/api/admin/users", json("POST", user)),
  setUserAdmin: (id: number, isAdmin: boolean) => request<void>(`/api/admin/users/${id}`, json("PATCH", { isAdmin })),
  resetUserPassword: (id: number, newPassword: string) =>
    request<void>(`/api/admin/users/${id}/password`, json("POST", { newPassword })),
  deleteUser: (id: number) => request<void>(`/api/admin/users/${id}`, { method: "DELETE" }),

  jellyfinLibrary: (search: string) =>
    request<JellyfinItem[]>(`/api/jellyfin/library?search=${encodeURIComponent(search)}`),
  jellyfinEpisodes: (seriesId: string) => request<JellyfinItem[]>(`/api/jellyfin/series/${seriesId}/episodes`),
  jellyfinSources: (itemId: string) => request<JellyfinMediaSource[]>(`/api/jellyfin/items/${itemId}/sources`),
  jellyfinImport: (body: { itemId: string; mediaSourceId?: string; subtitleIndex?: number; replace?: boolean }) =>
    request<ImportResult>("/api/jellyfin/import", json("POST", body)),

  reviewCounts: (mediaUnitId?: number | null) => request<ReviewCounts>(`/api/review/counts?${reviewQuery(mediaUnitId)}`),
  nextReview: (mediaUnitId?: number | null) =>
    request<{ card: ReviewCard | null; counts: ReviewCounts }>(`/api/review/next?${reviewQuery(mediaUnitId)}`),
  answerReview: (progressId: number, rating: Rating) =>
    request<{ progressId: number; dueAt: string; state: string }>(`/api/review/${progressId}`, json("POST", { rating })),
  addEpisodeToDeck: (mediaUnitId: number) =>
    request<{ added: number }>(`/api/media-units/${mediaUnitId}/deck`, { method: "POST" }),

  listMedia: () => request<Media[]>("/api/media"),
  getMedia: (id: number) => request<Media>(`/api/media/${id}`),
  jlptStats: () => request<JlptLevelStats[]>("/api/jlpt"),
  features: () => request<{ tmdb: boolean; jellyfin: boolean }>("/api/features"),
  refreshArtwork: (id: number, override?: { tmdbId: number; type: "tv" | "movie" }) =>
    request<Media>(`/api/media/${id}/artwork`, json("POST", override ?? {})),
  overallProgress: () => request<VocabularyProgress & { mode: LearningMode }>("/api/progress"),
  getMediaUnit: (id: number) => request<MediaUnit & { mediaTitle: string }>(`/api/media-units/${id}`),
  deleteMediaUnit: (id: number) => request<void>(`/api/media-units/${id}`, { method: "DELETE" }),

  getVocabulary: (id: number, mode?: LearningMode) =>
    request<{ mode: LearningMode; items: VocabularyItem[] }>(
      `/api/media-units/${id}/vocabulary${mode ? `?mode=${mode}` : ""}`,
    ),
  getOccurrences: (unitId: number, kind: LearningMode, itemId: number) =>
    request<Occurrence[]>(`/api/media-units/${unitId}/vocabulary/${kind}/${itemId}/occurrences`),
  getContext: (subtitleId: number) => request<ContextLine[]>(`/api/subtitles/${subtitleId}/context`),
  setProgress: (kind: LearningMode, itemId: number, status: ProgressStatus) =>
    request(`/api/progress/${kind}/${itemId}`, json("PUT", { status })),

  importSubtitles: (form: FormData) => request<ImportResult>("/api/import", { method: "POST", body: form }),
};

/** 83456 ms → "1:23" bzw. "1:02:03" */
export function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function unitLabel(unit: Pick<MediaUnit, "season" | "number" | "title" | "type">): string {
  const parts: string[] = [];
  if (unit.season !== null) parts.push(`Season ${unit.season}`);
  if (unit.number !== null) parts.push(`Episode ${unit.number}`);
  if (parts.length === 0) parts.push(unit.type === "movie" ? "Movie" : "Single");
  return unit.title ? `${parts.join(", ")}: ${unit.title}` : parts.join(", ");
}
