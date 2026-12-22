import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Kleiner OIDC-Anbieter über echtes HTTP: Discovery, JWKS, Anmeldung ohne Rückfrage, Token mit PKCE. */
export async function startFakeOidc() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, URLSearchParams>();
  const state = {
    claims: { sub: "u1", preferred_username: "Anna", name: "Anna A.", email: "anna@example.org" } as Record<string, unknown>,
    algorithms: ["RS256"],
    nonce: undefined as string | undefined,
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
    const issuer = `${url.origin}/app/`;
    const json = (body: object, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    if (url.pathname === "/app/.well-known/openid-configuration") {
      return json({
        issuer,
        authorization_endpoint: `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/token`,
        userinfo_endpoint: `${url.origin}/userinfo`,
        jwks_uri: `${url.origin}/jwks`,
        end_session_endpoint: `${url.origin}/logout`,
        id_token_signing_alg_values_supported: state.algorithms,
      });
    }
    if (url.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
    if (url.pathname === "/userinfo") return json(state.claims);
    if (url.pathname === "/authorize") {
      const code = randomUUID();
      codes.set(code, url.searchParams);
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.search = String(new URLSearchParams({ code, state: url.searchParams.get("state")! }));
      return response.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === "/token") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const form = new URLSearchParams(body);
      const asked = codes.get(form.get("code")!);
      codes.delete(form.get("code")!);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      const valid =
        asked &&
        form.get("client_id") === "wb" &&
        form.get("client_secret") === "oidc-secret" &&
        form.get("redirect_uri") === asked.get("redirect_uri") &&
        challenge === asked.get("code_challenge");
      if (!valid) return json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: issuer, aud: "wb", iat: now, exp: now + 300, nonce: state.nonce ?? asked.get("nonce"), ...state.claims };
      const content = `${encode({ alg: "RS256", kid: "k" })}.${encode(claims)}`;
      const idToken = `${content}.${sign("sha256", Buffer.from(content), privateKey).toString("base64url")}`;
      return json({ access_token: "at", token_type: "Bearer", expires_in: 300, id_token: idToken });
    }
    json({}, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, origin, issuer: `${origin}/app/`, close: () => new Promise((resolve) => server.close(resolve)) };
}
