import { setTimeout as sleep } from "node:timers/promises";

import type { LearningLanguage, NativeLanguage } from "../languages.js";

/**
 * Client für die DeepL-API (https://developers.deepl.com).
 * Übersetzt aus einer Lernsprache in die eigene Sprache, auf Wunsch mit Kontext. Der Kontext
 * selbst wird nicht übersetzt und zählt nicht zum Kontingent.
 */
const SOURCE_LANGUAGES: Record<LearningLanguage, string> = { ja: "JA", en: "EN" };
const TARGET_LANGUAGES: Record<NativeLanguage, string> = { de: "DE", en: "EN-US" };

const HOSTS = { free: "https://api-free.deepl.com", pro: "https://api.deepl.com" } as const;

/** Nach aufgebrauchtem Kontingent so lange nicht mehr anfragen */
const QUOTA_PAUSE_MS = 60 * 60 * 1000;

/** So viele Texte nimmt DeepL in einer Anfrage */
export const MAX_TEXTS = 50;

/** So oft versucht es eine Anfrage erneut, auf deren Antwort jemand wartet, mit jedes Mal doppelter Pause (1, 2, 4 s) */
const RETRIES = 3;
/** Im Hintergrund ist mehr Geduld möglich, zusammen rund eine Minute */
const PATIENT_RETRIES = 6;
const MAX_RETRY_DELAY_MS = 60_000;

const TOO_MANY = [429, 529];

/** Status für „Kontingent aufgebraucht“ und „Schlüssel abgelehnt“ */
export const QUOTA_USED_UP = 456;
export const KEY_REJECTED = 403;

/** Fehler, den der Nutzer sehen soll. */
export class DeeplError extends Error {
  constructor(
    message: string,
    /** HTTP-Status der Antwort, falls es eine gab */
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Für Arbeit im Hintergrund: bei Überlastung lange weiterversuchen statt aufzugeben */
export interface Patience {
  /** Vor jeder Pause */
  onWait?: () => void;
  /** Bricht auch eine Pause ab */
  signal?: AbortSignal;
}

/** So meldet DeepL „kein Limit gesetzt“ */
const UNLIMITED = 1_000_000_000_000;

export interface DeeplUsage {
  /** Kostenloser oder bezahlter Zugang. Den genauen Namen des Tarifs verrät DeepL nicht */
  plan: "free" | "paid";
  /** Zeichen des ganzen Kontos im laufenden Abrechnungszeitraum */
  used: number;
  /** `null` ohne Obergrenze */
  limit: number | null;
  /** Eigenes Limit dieses Schlüssels, falls im DeepL-Konto eines gesetzt ist */
  key: { used: number; limit: number } | null;
  /** Was dieser Schlüssel noch übersetzen darf, `null` ohne Obergrenze */
  left: number | null;
  /** Ende des Abrechnungszeitraums (ISO 8601), nur bei manchen bezahlten Tarifen bekannt */
  periodEnd: string | null;
}

/** Antwort von /usage. Die optionalen Felder gibt es nur bei bezahlten Tarifen. */
interface UsageResponse {
  character_count: number;
  character_limit: number;
  api_key_character_count?: number;
  api_key_character_limit?: number;
  end_time?: string;
}

export type DeeplClient = ReturnType<typeof createDeeplClient>;

export function createDeeplClient(options: { apiKey: string; fetch?: typeof fetch; retryDelayMs?: number; now?: () => number }) {
  const { apiKey, fetch: doFetch = fetch, retryDelayMs = 1_000, now = Date.now } = options;
  // Kostenlose Schlüssel enden auf ":fx". Liegt das daneben, hilft der zweite Versuch unten.
  let host: string = apiKey.endsWith(":fx") ? HOSTS.free : HOSTS.pro;
  let pausedUntil = 0;

  async function send(base: string, path: string, body?: object, timeoutMs = 15_000): Promise<Response> {
    try {
      return await doFetch(`${base}/v2${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `DeepL-Auth-Key ${apiKey}`, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DeeplError(`DeepL is unreachable: ${(error as Error).message}`);
    }
  }

  /** Wartet vor dem nächsten Versuch. `false`, wenn abgebrochen wurde. */
  async function wait(attempt: number, response: Response | null, patience?: Patience): Promise<boolean> {
    patience?.onWait?.();
    const asked = Number(response?.headers.get("retry-after")) * 1000 || 0;
    const delay = Math.min(MAX_RETRY_DELAY_MS, Math.max(retryDelayMs * 2 ** attempt, asked));
    await sleep(delay, undefined, { signal: patience?.signal }).catch(() => {});
    return !patience?.signal?.aborted;
  }

  /** Schickt die Anfrage, bei Überlastung mehrmals. Im Hintergrund auch bei Fehlern des Servers und der Verbindung. */
  async function sendPatiently(path: string, body?: object, patience?: Patience): Promise<Response> {
    const retries = patience ? PATIENT_RETRIES : RETRIES;
    for (let attempt = 0; ; attempt++) {
      let response: Response | null = null;
      try {
        response = await send(host, path, body, patience ? 60_000 : undefined);
        if (!TOO_MANY.includes(response.status) && !(patience && response.status >= 500)) return response;
      } catch (error) {
        if (!patience || attempt >= retries) throw error;
      }
      if (attempt >= retries || !(await wait(attempt, response, patience))) {
        if (response) return response;
        throw new DeeplError("Stopped");
      }
    }
  }

  async function request<T>(path: string, body?: object, patience?: Patience): Promise<T> {
    if (body && now() < pausedUntil) throw new DeeplError("The DeepL quota is used up", QUOTA_USED_UP);
    let response = await sendPatiently(path, body, patience);
    if (response.status === 403) {
      const other = host === HOSTS.free ? HOSTS.pro : HOSTS.free;
      const second = await send(other, path, body);
      if (second.status !== 403) {
        host = other;
        response = TOO_MANY.includes(second.status) ? await sendPatiently(path, body, patience) : second;
      }
    }
    if (response.status === KEY_REJECTED) throw new DeeplError("DeepL rejected the API key", KEY_REJECTED);
    if (response.status === QUOTA_USED_UP) {
      pausedUntil = now() + QUOTA_PAUSE_MS;
      throw new DeeplError("The DeepL quota is used up", QUOTA_USED_UP);
    }
    if (TOO_MANY.includes(response.status)) throw new DeeplError("Too many requests to DeepL. Try again in a moment.", response.status);
    if (!response.ok) throw new DeeplError(`DeepL responded with ${response.status}`, response.status);
    return (await response.json()) as T;
  }

  interface Options {
    xml?: boolean;
    patience?: Patience;
  }

  async function translateTexts(texts: string[], context: string, languages: { from: LearningLanguage; to: NativeLanguage }, { xml, patience }: Options) {
    const { translations } = await request<{ translations?: { text: string }[] }>(
      "/translate",
      {
        text: texts,
        source_lang: SOURCE_LANGUAGES[languages.from],
        target_lang: TARGET_LANGUAGES[languages.to],
        ...(context && { context }),
        // Eine Untertitelzeile bleibt ein Stück
        split_sentences: "0",
        ...(xml && { tag_handling: "xml", tag_handling_version: "v2" }),
      },
      patience,
    );
    if (translations?.length !== texts.length) throw new DeeplError("Unexpected response from DeepL");
    return translations.map(({ text }) => text?.trim() || null);
  }

  /**
   * Übersetzt bis zu MAX_TEXTS Texte mit einer Anfrage. Kontext gibt es dabei keinen, er würde für alle gelten. `null`,
   * wo DeepL nichts geliefert hat.
   */
  async function translateMany(texts: string[], languages: { from: LearningLanguage; to: NativeLanguage }, options: Options = {}): Promise<(string | null)[]> {
    try {
      return await translateTexts(texts, "", languages, options);
    } catch (error) {
      // Zu groß, oder ein einzelner Text gefällt DeepL nicht: Die anderen sollen trotzdem durchkommen
      if (!(error instanceof DeeplError) || ![400, 413].includes(error.status ?? 0)) throw error;
      if (texts.length === 1) return [null];
      const half = Math.ceil(texts.length / 2);
      return [...(await translateMany(texts.slice(0, half), languages, options)), ...(await translateMany(texts.slice(half), languages, options))];
    }
  }

  return {
    translateMany,

    /** Mit `xml` bleiben Tags im Text um die Wörter stehen, die sie im Original umschließen. */
    async translate(text: string, context: string, languages: { from: LearningLanguage; to: NativeLanguage }, options: { xml?: boolean } = {}): Promise<string> {
      const [translated] = await translateTexts([text], context, languages, options);
      if (!translated) throw new DeeplError("Unexpected response from DeepL");
      return translated;
    },

    async usage(): Promise<DeeplUsage> {
      const usage = await request<UsageResponse>("/usage");
      const used = usage.character_count;
      const limit = usage.character_limit < UNLIMITED ? usage.character_limit : null;
      const keyLimit = usage.api_key_character_limit ?? UNLIMITED;
      const key = keyLimit < UNLIMITED ? { used: usage.api_key_character_count ?? 0, limit: keyLimit } : null;
      const left = [limit !== null && limit - used, key && key.limit - key.used].filter((rest) => typeof rest === "number");
      return {
        // Erst nach der Anfrage steht fest, welcher Server den Schlüssel kennt
        plan: host === HOSTS.free ? "free" : "paid",
        used,
        limit,
        key,
        left: left.length ? Math.max(0, Math.min(...left)) : null,
        periodEnd: usage.end_time ?? null,
      };
    },
  };
}
