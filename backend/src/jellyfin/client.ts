/**
 * Minimaler Jellyfin-Client. Wird erweitert, sobald Bibliothek,
 * Untertitel und Player dazukommen.
 */
export interface JellyfinAuthResult {
  userId: string;
  userName: string;
  accessToken: string;
}

export interface JellyfinClient {
  /** Basis-URL des Servers, z. B. https://jellyfin.example.org */
  readonly url: string;
  authenticate(username: string, password: string): Promise<JellyfinAuthResult | null>;
}

const CLIENT_NAME = "Watchabulary";
const CLIENT_VERSION = "0.1.0";

/** Authorization-Header im Jellyfin-Format. */
export function authorizationHeader(deviceId: string, token?: string): string {
  const parts = [
    `Client="${CLIENT_NAME}"`,
    `Device="Watchabulary Server"`,
    `DeviceId="${deviceId}"`,
    `Version="${CLIENT_VERSION}"`,
  ];
  if (token) parts.push(`Token="${token}"`);
  return `MediaBrowser ${parts.join(", ")}`;
}

export class JellyfinError extends Error {}

export function createJellyfinClient(
  url: string,
  options: { deviceId?: string; fetch?: typeof fetch } = {},
): JellyfinClient {
  const baseUrl = url.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const deviceId = options.deviceId ?? "watchabulary-server";

  return {
    url: baseUrl,

    /** Meldet einen Nutzer an. `null` bei falschen Zugangsdaten. */
    async authenticate(username, password) {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/Users/AuthenticateByName`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: authorizationHeader(deviceId),
          },
          body: JSON.stringify({ Username: username, Pw: password }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw new JellyfinError(`Jellyfin nicht erreichbar: ${(error as Error).message}`);
      }

      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new JellyfinError(`Jellyfin antwortet mit ${response.status}`);

      const body = (await response.json()) as {
        User?: { Id?: string; Name?: string };
        AccessToken?: string;
      };
      if (!body.User?.Id || !body.AccessToken) throw new JellyfinError("Unerwartete Antwort von Jellyfin");

      return { userId: body.User.Id, userName: body.User.Name ?? username, accessToken: body.AccessToken };
    },
  };
}
