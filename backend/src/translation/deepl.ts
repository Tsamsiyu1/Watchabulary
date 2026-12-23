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

/** Fehler, den der Nutzer sehen soll. */
export class DeeplError extends Error {}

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

  async function send(base: string, path: string, body?: object): Promise<Response> {
    try {
      return await doFetch(`${base}/v2${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `DeepL-Auth-Key ${apiKey}`, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new DeeplError(`DeepL is unreachable: ${(error as Error).message}`);
    }
  }

  async function request<T>(path: string, body?: object): Promise<T> {
    if (body && now() < pausedUntil) throw new DeeplError("The DeepL quota is used up");
    let response = await send(host, path, body);
    if (response.status === 403) {
      const other = host === HOSTS.free ? HOSTS.pro : HOSTS.free;
      const second = await send(other, path, body);
      if (second.status !== 403) {
        host = other;
        response = second;
      }
    }
    if ([429, 529].includes(response.status)) {
      await new Promise((done) => setTimeout(done, retryDelayMs));
      response = await send(host, path, body);
    }
    if (response.status === 403) throw new DeeplError("DeepL rejected the API key");
    if (response.status === 456) {
      pausedUntil = now() + QUOTA_PAUSE_MS;
      throw new DeeplError("The DeepL quota is used up");
    }
    if ([429, 529].includes(response.status)) throw new DeeplError("Too many requests to DeepL. Try again in a moment.");
    if (!response.ok) throw new DeeplError(`DeepL responded with ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    /** Mit `xml` bleiben Tags im Text um die Wörter stehen, die sie im Original umschließen. */
    async translate(text: string, context: string, languages: { from: LearningLanguage; to: NativeLanguage }, options: { xml?: boolean } = {}): Promise<string> {
      const { translations } = await request<{ translations?: { text: string }[] }>("/translate", {
        text: [text],
        source_lang: SOURCE_LANGUAGES[languages.from],
        target_lang: TARGET_LANGUAGES[languages.to],
        context,
        // Eine Untertitelzeile bleibt ein Stück
        split_sentences: "0",
        ...(options.xml && { tag_handling: "xml", tag_handling_version: "v2" }),
      });
      const translated = translations?.[0]?.text?.trim();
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
