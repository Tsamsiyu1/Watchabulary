import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { ankiWords, exportToAnki } from "../anki/export.js";
import { createMediaExports, ExportRunningError } from "../anki/media-export.js";
import { createBackup } from "../backup/create.js";
import { BackupError, MAX_BACKUP_BYTES, packBackup, unpackBackup } from "../backup/file.js";
import { restoreBackup } from "../backup/restore.js";
import type { Db } from "../db/index.js";
import type { JellyfinClient, JellyfinSession } from "../jellyfin/client.js";
import type { LearningLanguage } from "../languages.js";
import type { ToolsFor } from "../lib/language-tools.js";
import { ListError } from "../lists/lists.js";
import { hasPermission } from "../users/access.js";
import { getLearningLanguage, getLearningMode } from "../users/settings.js";

export interface BackupRouteDependencies {
  db: Db;
  toolsFor: ToolsFor;
  activeLanguages: () => readonly LearningLanguage[];
  /** Bei jeder Anfrage neu lesen, der Admin kann den Server ändern */
  readonly jellyfin: JellyfinClient | null;
  readonly jellyfinSession: JellyfinSession | null;
}

const exportSchema = z.object({
  words: z.enum(ankiWords, `words must be one of ${ankiWords.join(", ")}`).default("all"),
  /** Beginn des heutigen Lerntags beim Nutzer, sonst gilt Mitternacht auf dem Server */
  dayStart: z.coerce
    .date()
    .catch(() => new Date(new Date().setHours(0, 0, 0, 0))),
});
const mediaExportSchema = exportSchema
  .extend({ audio: z.boolean().default(false), image: z.boolean().default(false) })
  .refine(({ audio, image }) => audio || image, "Choose sound, image or both");

/** Eigenen Lernstand sichern, wiederherstellen und nach Anki mitnehmen. */
export function registerBackupRoutes(app: FastifyInstance, deps: BackupRouteDependencies) {
  const { db, toolsFor, activeLanguages } = deps;

  app.get("/api/backup", async (request, reply) => {
    const file = await packBackup(await createBackup(db, request.userId));
    // Nicht als Content-Encoding: Die Datei soll gepackt auf der Platte landen
    return reply.type("application/gzip").header("cache-control", "no-store").send(file);
  });

  app.post<{ Querystring: { mode?: string } }>("/api/backup/restore", async (request, reply) => {
    const { mode } = request.query;
    if (mode !== "merge" && mode !== "replace") return reply.code(400).send({ error: "mode must be merge or replace" });
    const file = await request.file({ limits: { fileSize: MAX_BACKUP_BYTES } });
    if (!file) return reply.code(400).send({ error: "No file uploaded" });
    try {
      const backup = await unpackBackup(await file.toBuffer());
      return await restoreBackup(db, request.userId, backup, {
        toolsFor,
        replace: mode === "replace",
        trusted: request.isAdmin,
        activeLanguages: activeLanguages(),
      });
    } catch (error) {
      if (error instanceof BackupError || error instanceof ListError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  const noWords = { error: "There are no words to export yet" };

  app.get("/api/export/anki", async (request, reply) => {
    const { data, error } = exportSchema.safeParse(request.query);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    const { tokenizer } = await toolsFor(await getLearningLanguage(db, request.userId));
    const file = await exportToAnki(db, tokenizer, request.userId, { ...data, mode: await getLearningMode(db, request.userId) });
    if (!file) return reply.code(404).send(noWords);
    return reply.type("application/octet-stream").header("cache-control", "no-store").send(file);
  });

  // --- Mit Ton und Bild: läuft im Hintergrund ---------------------------

  const exports = createMediaExports(db);
  const mayExportMedia = (userId: number) => hasPermission(db, userId, "exportMedia");
  const notAllowed = { error: "Your account cannot export sound and images" };
  app.addHook("onClose", () => exports.close());

  app.post("/api/export/anki/media", async (request, reply) => {
    if (!(await mayExportMedia(request.userId))) return reply.code(403).send(notAllowed);
    const { data, error } = mediaExportSchema.safeParse(request.body ?? {});
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    const { jellyfin: client, jellyfinSession: session } = deps;
    if (!client || !session) return reply.code(404).send({ error: "Sound and images need a connected Jellyfin server" });
    const { tokenizer } = await toolsFor(await getLearningLanguage(db, request.userId));
    try {
      const status = await exports.start(tokenizer, request.userId, { client, session }, { ...data, mode: await getLearningMode(db, request.userId) });
      return status ? reply.code(202).send(status) : reply.code(404).send(noWords);
    } catch (problem) {
      if (problem instanceof ExportRunningError) return reply.code(409).send({ error: problem.message });
      throw problem;
    }
  });

  /** Darf der Nutzer das, und wie weit ist sein Export? Null ohne Export. */
  app.get("/api/export/anki/media", async (request, reply) => {
    const allowed = await mayExportMedia(request.userId);
    return reply.header("cache-control", "no-store").send({ allowed, export: allowed ? exports.status(request.userId) : null });
  });

  app.get("/api/export/anki/media/file", async (request, reply) => {
    if (!(await mayExportMedia(request.userId))) return reply.code(403).send(notAllowed);
    const path = exports.file(request.userId);
    if (!path) return reply.code(404).send({ error: "This export is no longer available" });
    const { size, mtime } = await stat(path);
    return reply
      .type("application/octet-stream")
      .header("content-length", size)
      .header("content-disposition", `attachment; filename="watchabulary-${mtime.toISOString().slice(0, 10)}.apkg"`)
      .header("cache-control", "no-store")
      .send(createReadStream(path));
  });

  app.delete("/api/export/anki/media", async (request, reply) => {
    await exports.discard(request.userId);
    return reply.code(204).send();
  });
}
