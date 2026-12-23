import type { FastifyInstance } from "fastify";

import { ankiWords, exportToAnki, type AnkiWords } from "../anki/export.js";
import { createBackup } from "../backup/create.js";
import { BackupError, MAX_BACKUP_BYTES, packBackup, unpackBackup } from "../backup/file.js";
import { restoreBackup } from "../backup/restore.js";
import type { Db } from "../db/index.js";
import type { LearningLanguage } from "../languages.js";
import type { ToolsFor } from "../lib/language-tools.js";
import { ListError } from "../lists/lists.js";
import { getLearningLanguage, getLearningMode } from "../users/settings.js";

export interface BackupRouteDependencies {
  db: Db;
  toolsFor: ToolsFor;
  activeLanguages: () => readonly LearningLanguage[];
}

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

  app.get<{ Querystring: { words?: string; dayStart?: string } }>("/api/export/anki", async (request, reply) => {
    const words = request.query.words ?? "all";
    if (!(ankiWords as readonly string[]).includes(words)) {
      return reply.code(400).send({ error: `words must be one of ${ankiWords.join(", ")}` });
    }
    const dayStart = new Date(request.query.dayStart ?? "");
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    const { tokenizer } = await toolsFor(await getLearningLanguage(db, request.userId));
    const file = await exportToAnki(db, tokenizer, request.userId, {
      mode: await getLearningMode(db, request.userId),
      words: words as AnkiWords,
      dayStart: Number.isNaN(dayStart.getTime()) ? fallback : dayStart,
    });
    if (!file) return reply.code(404).send({ error: "There are no words to export yet" });
    return reply.type("application/octet-stream").header("cache-control", "no-store").send(file);
  });
}
