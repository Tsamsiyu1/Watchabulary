import { BOOK_FORMATS } from "../lib/books/parse.js";

/**
 * Client für BookOrbit (https://github.com/bookorbit/bookorbit), eine selbst gehostete Büchersammlung.
 * Angemeldet wird mit einem API-Schlüssel. Lesezugriff reicht, aber das Recht zum Herunterladen muss bei ihm angehakt
 * sein: Ein Schlüssel hat nur Rechte, die ihm ausdrücklich gegeben wurden, auch wenn er einem Admin gehört.
 */

/** Fehler, den der Nutzer sehen soll. */
export class BookOrbitError extends Error {}

export interface BookOrbitFile {
  id: number;
  format: string;
  sizeBytes: number | null;
}

export interface BookOrbitBook {
  id: number;
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: string | null;
  hasCover: boolean;
  /** Nur Dateien, die sich importieren lassen, die beste zuerst */
  files: BookOrbitFile[];
}

/** Antwort von BookOrbit: in Listen sind Autoren Namen, bei einem einzelnen Buch Objekte */
interface RawBook {
  id: number;
  title: string | null;
  authors?: (string | { name: string })[];
  seriesName?: string | null;
  seriesIndex?: string | number | null;
  hasCover?: boolean;
  files?: { id: number; format: string | null; sizeBytes?: number | null }[];
}

export const BOOKORBIT_PAGE_SIZE = 30;
/** Längere Suchen lehnt BookOrbit ab */
const MAX_SEARCH_LENGTH = 200;
const DOWNLOAD_PERMISSION = "library_download";
const DOWNLOAD_ERROR = "This BookOrbit API key may not download books. Create a new key and tick “Download books” under “Extra permissions”.";
const MAX_COVER_BYTES = 8 * 1024 * 1024;

const toBook = (raw: RawBook): BookOrbitBook => ({
  id: raw.id,
  title: raw.title?.trim() || "Untitled book",
  authors: (raw.authors ?? []).map((author) => (typeof author === "string" ? author : author.name)),
  series: raw.seriesName ?? null,
  seriesIndex: raw.seriesIndex == null ? null : String(raw.seriesIndex),
  hasCover: raw.hasCover ?? false,
  files: (raw.files ?? [])
    .map(({ id, format, sizeBytes }) => ({ id, format: (format ?? "").toLowerCase(), sizeBytes: sizeBytes ?? null }))
    .filter((file) => BOOK_FORMATS.includes(file.format))
    .sort((a, b) => BOOK_FORMATS.indexOf(a.format) - BOOK_FORMATS.indexOf(b.format)),
});

/** Liest die Antwort und bricht ab, sobald sie zu groß wird. */
async function readLimited(response: Response, limit: number, tooLarge: string): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > limit) throw new BookOrbitError(tooLarge);
    parts.push(part);
  }
  return Buffer.concat(parts);
}

export type BookOrbitClient = ReturnType<typeof createBookOrbitClient>;

export function createBookOrbitClient(options: { url: string; apiKey: string; fetch?: typeof fetch }) {
  const { url, apiKey, fetch: doFetch = fetch } = options;

  async function request(path: string, { body, timeout = 20_000 }: { body?: object; timeout?: number } = {}): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(`${url}/api/v1${path}`, {
        method: body ? "POST" : "GET",
        headers: { "X-Api-Key": apiKey, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        // Sonst ginge der Schlüssel an den Server, auf den umgeleitet wird
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw new BookOrbitError(`BookOrbit is unreachable: ${(error as Error).message}`);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      const target = location && URL.canParse(location, url) ? new URL(location, url).origin : "another address";
      throw new BookOrbitError(`BookOrbit redirects to ${target}. Enter the address it redirects to.`);
    }
    if (response.status === 401 || response.status === 403) {
      const { errorCode } = (await response.clone().json().catch(() => ({}))) as { errorCode?: string };
      if (errorCode === "API_KEYS_DISABLED") throw new BookOrbitError("API keys are turned off in BookOrbit");
    }
    if (response.status === 401) throw new BookOrbitError("BookOrbit rejected the API key. It may have expired.");
    if (response.status === 429) throw new BookOrbitError("Too many requests to BookOrbit. Try again in a moment.");
    return response;
  }

  async function json<T>(path: string, body?: object): Promise<T> {
    const response = await request(path, { body });
    if (response.status === 403) throw new BookOrbitError("BookOrbit does not allow this API key to read the library");
    if (!response.ok) throw new BookOrbitError(`BookOrbit responded with ${response.status}`);
    try {
      return (await response.json()) as T;
    } catch {
      throw new BookOrbitError(`No BookOrbit server found at ${url}`);
    }
  }

  return {
    /** Prüft Adresse, Schlüssel und das Recht zum Herunterladen */
    async verify(): Promise<void> {
      const user = await json<{ permissions?: unknown; isSuperuser?: boolean }>("/auth/me");
      if (!Array.isArray(user?.permissions)) throw new BookOrbitError(`No BookOrbit server found at ${url}`);
      if (!user.isSuperuser && !user.permissions.includes(DOWNLOAD_PERMISSION)) {
        throw new BookOrbitError(DOWNLOAD_ERROR);
      }
    },

    /** Bücher, die sich importieren lassen, nach Titel. `page` beginnt bei 0. */
    async search(search: string, page = 0): Promise<{ books: BookOrbitBook[]; total: number }> {
      const q = search.trim().slice(0, MAX_SEARCH_LENGTH);
      const result = await json<{ items: RawBook[]; total: number }>("/books/query", {
        ...(q && { q }),
        filter: { type: "group", join: "AND", rules: [{ type: "rule", field: "format", operator: "includesAny", value: BOOK_FORMATS }] },
        sort: [{ field: "title", dir: "asc" }],
        pagination: { page, size: BOOKORBIT_PAGE_SIZE },
      });
      return { books: result.items.map(toBook), total: result.total };
    },

    async book(id: number): Promise<BookOrbitBook | null> {
      const response = await request(`/books/${id}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new BookOrbitError(`BookOrbit responded with ${response.status}`);
      return toBook((await response.json()) as RawBook);
    },

    async cover(id: number): Promise<Uint8Array | null> {
      const response = await request(`/books/${id}/thumbnail`);
      return response.ok ? await readLimited(response, MAX_COVER_BYTES, "This cover is too large") : null;
    },

    async download(fileId: number, limit: number): Promise<Uint8Array> {
      const response = await request(`/books/files/${fileId}/download`, { timeout: 5 * 60_000 });
      if (response.status === 403) {
        throw new BookOrbitError(DOWNLOAD_ERROR);
      }
      if (!response.ok) throw new BookOrbitError(`The book could not be downloaded from BookOrbit (${response.status})`);
      try {
        return await readLimited(response, limit, "This book file is too large");
      } catch (error) {
        throw error instanceof BookOrbitError ? error : new BookOrbitError(`The download from BookOrbit broke off: ${(error as Error).message}`);
      }
    },
  };
}
