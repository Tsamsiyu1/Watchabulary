export type LearningMode = "form" | "lemma";
export type ProgressStatus = "new" | "learning" | "known" | "ignored";

export interface MediaUnit {
  id: number;
  mediaId: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
  subtitleCount: number;
}

export interface Media {
  id: number;
  title: string;
  type: string;
  language: string;
  units: MediaUnit[];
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
    throw new ApiError(body.error ?? `Fehler ${response.status}`, response.status, body);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export interface User {
  id: number;
  username: string;
  displayName: string | null;
  hasPassword: boolean;
  jellyfinLinked: boolean;
}

export interface AuthConfig {
  registration: boolean;
  jellyfin: { url: string } | null;
}

export const api = {
  authConfig: () => request<AuthConfig>("/api/auth/config"),
  me: () => request<User>("/api/auth/me"),
  login: (username: string, password: string) => request<User>("/api/auth/login", json("POST", { username, password })),
  register: (username: string, password: string) =>
    request<User>("/api/auth/register", json("POST", { username, password })),
  loginWithJellyfin: (username: string, password: string) =>
    request<User>("/api/auth/jellyfin", json("POST", { username, password })),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  changePassword: (currentPassword: string | undefined, newPassword: string) =>
    request<User>("/api/auth/password", json("PUT", { currentPassword, newPassword })),
  linkJellyfin: (username: string, password: string) =>
    request<User>("/api/auth/jellyfin/link", json("POST", { username, password })),
  unlinkJellyfin: () => request<User>("/api/auth/jellyfin/link", { method: "DELETE" }),

  getSettings: () => request<{ learningMode: LearningMode }>("/api/settings"),
  setLearningMode: (learningMode: LearningMode) =>
    request<{ learningMode: LearningMode }>("/api/settings", json("PUT", { learningMode })),

  listMedia: () => request<Media[]>("/api/media"),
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
  if (unit.season !== null) parts.push(`Staffel ${unit.season}`);
  if (unit.number !== null) parts.push(`Folge ${unit.number}`);
  if (parts.length === 0) parts.push(unit.type === "movie" ? "Film" : "Einzeln");
  return unit.title ? `${parts.join(", ")}: ${unit.title}` : parts.join(", ");
}
