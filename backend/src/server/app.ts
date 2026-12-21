import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { existsSync } from "node:fs";

import type { Db } from "../db/index.js";
import { learningModes, type LearningMode } from "../db/schema.js";
import { ImportConflictError, importSubtitles } from "../import/import-subtitles.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import { grammarLabels } from "../lib/japanese/grammar.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { deleteMediaUnit, getMediaUnit, listMedia } from "../media/media.js";
import {
  AccountError,
  changePassword,
  getPublicUser,
  linkJellyfin,
  login,
  loginWithJellyfin,
  register,
  unlinkJellyfin,
} from "../auth/accounts.js";
import { createSession, deleteExpiredSessions, deleteSession, getSessionUser, SESSION_DURATION_MS } from "../auth/sessions.js";
import { JellyfinError, type JellyfinClient } from "../jellyfin/client.js";
import { progressStatuses, setProgress, type ProgressStatus } from "../users/users.js";
import { getLearningMode, setLearningMode } from "../users/settings.js";
import { getEpisodeVocabulary } from "../vocabulary/episode-vocabulary.js";
import { getOccurrences, getSubtitleContext } from "../vocabulary/occurrences.js";

export interface AppDependencies {
  db: Db;
  tokenizer: Tokenizer;
  dictionary: Dictionary | null;
  /** Gebautes Frontend (frontend/dist), wird unter / ausgeliefert */
  staticDir?: string;
  /** Optional: Jellyfin-Server für Anmeldung */
  jellyfin?: JellyfinClient | null;
  allowRegistration?: boolean;
  secureCookies?: boolean;
  logger?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Angemeldeter Nutzer, gesetzt vom Auth-Hook */
    userId: number;
  }
}

export const SESSION_COOKIE = "wb_session";

/** Routen, die ohne Anmeldung erreichbar sind. */
const PUBLIC_ROUTES = new Set([
  "/api/health",
  "/api/auth/config",
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/jellyfin",
]);

/** Maximale Größe einer Untertiteldatei. */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const isMode = (value: unknown): value is LearningMode =>
  typeof value === "string" && (learningModes as readonly string[]).includes(value);

const isStatus = (value: unknown): value is ProgressStatus =>
  typeof value === "string" && (progressStatuses as readonly string[]).includes(value);

const toId = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const optionalNumber = (value: string | undefined) => {
  if (value === undefined || value.trim() === "") return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
};

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { db, tokenizer, dictionary } = deps;
  const app = Fastify({ logger: deps.logger ?? false });

  const { jellyfin = null, allowRegistration = true, secureCookies = false } = deps;

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  deleteExpiredSessions(db);

  // --- Anmeldung -------------------------------------------------------

  app.decorateRequest("userId", 0);

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0];
    if (!path.startsWith("/api/") || PUBLIC_ROUTES.has(path)) return;

    const token = request.cookies[SESSION_COOKIE];
    const user = token ? getSessionUser(db, token) : null;
    if (!user) return reply.code(401).send({ error: "Nicht angemeldet" });
    request.userId = user.id;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AccountError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof JellyfinError) return reply.code(502).send({ error: error.message });
    return reply.send(error);
  });

  const startSession = (reply: import("fastify").FastifyReply, userId: number) => {
    const { token } = createSession(db, userId);
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookies,
      maxAge: SESSION_DURATION_MS / 1000,
    });
    return getPublicUser(db, userId);
  };

  type Credentials = { Body: { username?: string; password?: string } };
  const credentials = (body: Credentials["Body"] | undefined) => ({
    username: String(body?.username ?? ""),
    password: String(body?.password ?? ""),
  });

  app.get("/api/auth/config", async () => ({
    registration: allowRegistration,
    jellyfin: jellyfin ? { url: jellyfin.url } : null,
  }));

  app.post<Credentials>("/api/auth/register", async (request, reply) => {
    if (!allowRegistration) return reply.code(403).send({ error: "Registrierung ist deaktiviert" });
    const { username, password } = credentials(request.body);
    const userId = await register(db, username, password);
    return reply.code(201).send(startSession(reply, userId));
  });

  app.post<Credentials>("/api/auth/login", async (request, reply) => {
    const { username, password } = credentials(request.body);
    const userId = await login(db, username, password);
    if (!userId) return reply.code(401).send({ error: "Benutzername oder Passwort falsch" });
    return startSession(reply, userId);
  });

  app.post<Credentials>("/api/auth/jellyfin", async (request, reply) => {
    if (!jellyfin) return reply.code(404).send({ error: "Kein Jellyfin-Server eingerichtet" });
    const { username, password } = credentials(request.body);
    const auth = await jellyfin.authenticate(username, password);
    if (!auth) return reply.code(401).send({ error: "Jellyfin-Anmeldung fehlgeschlagen" });
    return startSession(reply, loginWithJellyfin(db, auth));
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/api/auth/me", async (request) => getPublicUser(db, request.userId));

  app.put<{ Body: { currentPassword?: string; newPassword?: string } }>(
    "/api/auth/password",
    async (request) => {
      await changePassword(db, request.userId, request.body?.currentPassword, String(request.body?.newPassword ?? ""));
      return getPublicUser(db, request.userId);
    },
  );

  app.post<Credentials>("/api/auth/jellyfin/link", async (request, reply) => {
    if (!jellyfin) return reply.code(404).send({ error: "Kein Jellyfin-Server eingerichtet" });
    const { username, password } = credentials(request.body);
    const auth = await jellyfin.authenticate(username, password);
    if (!auth) return reply.code(401).send({ error: "Jellyfin-Anmeldung fehlgeschlagen" });
    linkJellyfin(db, request.userId, auth);
    return getPublicUser(db, request.userId);
  });

  app.delete("/api/auth/jellyfin/link", async (request) => {
    unlinkJellyfin(db, request.userId);
    return getPublicUser(db, request.userId);
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/grammar-labels", async () => grammarLabels);

  // --- Einstellungen ---------------------------------------------------

  app.get("/api/settings", async (request) => ({ learningMode: getLearningMode(db, request.userId) }));

  app.put<{ Body: { learningMode?: string } }>("/api/settings", async (request, reply) => {
    const mode = request.body?.learningMode;
    if (!isMode(mode)) {
      return reply.code(400).send({ error: `learningMode muss ${learningModes.join(" oder ")} sein` });
    }
    setLearningMode(db, request.userId, mode);
    return { learningMode: mode };
  });

  // --- Medien ----------------------------------------------------------

  app.get("/api/media", async () => listMedia(db));

  app.get<{ Params: { id: string } }>("/api/media-units/:id", async (request, reply) => {
    const id = toId(request.params.id);
    const unit = id && getMediaUnit(db, id);
    if (!unit) return reply.code(404).send({ error: "Episode nicht gefunden" });
    return unit;
  });

  app.delete<{ Params: { id: string } }>("/api/media-units/:id", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !deleteMediaUnit(db, id)) return reply.code(404).send({ error: "Episode nicht gefunden" });
    return reply.code(204).send();
  });

  // --- Vokabeln --------------------------------------------------------

  app.get<{
    Params: { id: string };
    Querystring: { mode?: string; lang?: string; functionWords?: string };
  }>("/api/media-units/:id/vocabulary", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !getMediaUnit(db, id)) return reply.code(404).send({ error: "Episode nicht gefunden" });

    const mode = isMode(request.query.mode) ? request.query.mode : getLearningMode(db, request.userId);
    const items = getEpisodeVocabulary(db, id, {
      mode,
      userId: request.userId,
      language: request.query.lang ?? "ger",
      includeFunctionWords: request.query.functionWords === "true",
    });
    return { mode, items };
  });

  app.get<{ Params: { id: string; kind: string; itemId: string } }>(
    "/api/media-units/:id/vocabulary/:kind/:itemId/occurrences",
    async (request, reply) => {
      const id = toId(request.params.id);
      const itemId = toId(request.params.itemId);
      const { kind } = request.params;
      if (!id || !itemId || !isMode(kind)) return reply.code(400).send({ error: "Ungültige Anfrage" });
      return getOccurrences(db, id, kind, itemId);
    },
  );

  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string } }>(
    "/api/subtitles/:id/context",
    async (request, reply) => {
      const id = toId(request.params.id);
      const before = Math.min(Number(request.query.before ?? 5), 60) * 1000;
      const after = Math.min(Number(request.query.after ?? 5), 60) * 1000;
      const context = id && getSubtitleContext(db, id, before, after);
      if (!context) return reply.code(404).send({ error: "Untertitel nicht gefunden" });
      return context;
    },
  );

  app.put<{ Params: { kind: string; itemId: string }; Body: { status?: string } }>(
    "/api/progress/:kind/:itemId",
    async (request, reply) => {
      const itemId = toId(request.params.itemId);
      const { kind } = request.params;
      const status = request.body?.status;
      if (!itemId || !isMode(kind) || !isStatus(status)) {
        return reply.code(400).send({ error: `status muss ${progressStatuses.join(", ")} sein` });
      }
      setProgress(db, request.userId, kind, itemId, status);
      return { kind, id: itemId, status };
    },
  );

  // --- Import ----------------------------------------------------------

  app.post("/api/import", async (request, reply) => {
    const file = await request.file();
    if (!file) return reply.code(400).send({ error: "Keine Datei hochgeladen" });

    const content = (await file.toBuffer()).toString("utf8");
    const field = (name: string) => {
      const value = file.fields[name];
      return value && !Array.isArray(value) && value.type === "field" ? String(value.value) : undefined;
    };

    const title = field("title")?.trim();
    if (!title) return reply.code(400).send({ error: "Titel fehlt" });

    const season = optionalNumber(field("season"));
    const number = optionalNumber(field("episode"));

    try {
      const result = await importSubtitles(db, tokenizer, dictionary, {
        content,
        media: { title, type: field("type") || "anime" },
        unit: {
          type: number === null ? "movie" : "episode",
          season,
          number,
          title: field("unitTitle")?.trim() || null,
        },
        replace: field("replace") === "true",
      });
      return reply.code(201).send(result);
    } catch (error) {
      if (error instanceof ImportConflictError) {
        return reply.code(409).send({ error: error.message, mediaUnitId: error.mediaUnitId });
      }
      throw error;
    }
  });

  // --- Frontend --------------------------------------------------------

  if (deps.staticDir && existsSync(deps.staticDir)) {
    await app.register(fastifyStatic, { root: deps.staticDir });
    // Single-Page-App: unbekannte Pfade außerhalb von /api liefern index.html
    app.setNotFoundHandler((request, reply) => {
      const path = request.url.split("?")[0];
      // API-Aufrufe und fehlende Dateien (z. B. alte Assets) bekommen ein echtes 404
      if (path.startsWith("/api/") || /\.[a-z0-9]+$/i.test(path)) {
        return reply.code(404).send({ error: "Nicht gefunden" });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
