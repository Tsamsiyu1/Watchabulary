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

export interface DeeplUsage {
  /** Zeichen in diesem Abrechnungsmonat */
  used: number;
  limit: number;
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
      const { character_count: used, character_limit: limit } = await request<{ character_count: number; character_limit: number }>("/usage");
      return { used, limit };
    },
  };
}
