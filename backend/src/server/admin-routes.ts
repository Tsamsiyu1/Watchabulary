import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import type { Auth } from "../auth/auth.js";
import type { Db } from "../db/index.js";
import { lemmas } from "../db/schema.js";
import type { AutoImport } from "../import/auto-import.js";
import type { DictionaryService } from "../dictionary/service.js";
import { DEFAULT_LEARNING_LANGUAGE, learningLanguages, pickMeanings, toLearningLanguage, type LearningLanguage } from "../languages.js";
import type { ToolsFor } from "../lib/language-tools.js";
import { createUser, deleteUser, listUsers, resetPassword, setAdmin, UserAdminError } from "../users/admin.js";
import { createLibrary, deleteLibrary, LibraryError, listLibraries, moveMedia, renameLibrary } from "../media/libraries.js";
import { isRatingSourceError, listTitles, refreshAgeRating, refreshAgeRatings, setAgeRating, type RatingSources } from "../media/ratings.js";
import { accessSchema, getDefaultAccess, MAX_AGE, setAccess, setDefaultAccess } from "../users/access.js";
import { getLearningLanguage, getNativeLanguage } from "../users/settings.js";
import { getServerStats } from "../stats/server-stats.js";
import { timeZoneFrom } from "../stats/stats.js";
import { syncStudies } from "../study/studies.js";
import type { WordProcessor } from "../vocabulary/process-words.js";
import { aiWordStatus, chooseAiWords, dropChosenWords, exportAiWords, finishAiWords, markChecked, readAiAnswer } from "../vocabulary/ai-words.js";
import { correctablePos, CorrectionError, correctWord, previewCorrection } from "../vocabulary/corrections.js";
import { dismissReports } from "../vocabulary/reports.js";
import { exportScopeSchema, scopeExists } from "../vocabulary/export-scope.js";
import { exportWords } from "../vocabulary/word-export.js";
import { MAX_WORD_FILE_BYTES, readWordFile, WordFileError } from "../vocabulary/word-file.js";
import { importWords, IMPORT_SHOWN } from "../vocabulary/word-import.js";
import { findScene, listWords, setWordsRemoved, updateWord, wordFilters } from "../vocabulary/words.js";
import { DeeplError, type DeeplClient } from "../translation/deepl.js";
import type { LineTranslator } from "../translation/line-translator.js";
import { SettingsError, type ServerSettings } from "./settings.js";
import { serverVersion } from "./version.js";

const MAX_AI_ANSWER_BYTES = 20 * 1024 * 1024;

const idSchema = z.coerce.number().int().positive();
const languageSchema = z.enum(learningLanguages);
const wordListSchema = z.object({
  /** Ohne Angabe die Lernsprache des Admins */
  language: languageSchema.optional(),
  filter: z.enum(wordFilters).default("attention"),
  search: z.string().max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
});
const wordSchema = z.object({
  reading: z.string().max(100).nullable(),
  meanings: z.array(z.string().max(500)).max(100),
});
const correctionSchema = z.object({
  occurrenceId: z.coerce.number().int().positive().optional(),
  before: z.coerce.number().int().min(-100).max(100),
  after: z.coerce.number().int().min(-100).max(100),
  baseForm: z.string().trim().min(1).max(100),
});
const removeWordsSchema = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), removed: z.boolean() });
const librarySchema = z.object({ name: z.string().trim().min(1).max(100) });
const newUserSchema = z.object({ username: z.string(), password: z.string(), isAdmin: z.boolean().default(false) });

/**
 * Server-Einstellungen und Benutzerverwaltung. Alles unter /api/admin/
 * ist nur für Administratoren, das prüft der Auth-Hook in app.ts.
 */
export function registerAdminRoutes(app: FastifyInstance, deps: {
    db: Db;
    auth: Auth;
    settings: ServerSettings | null;
    translator: LineTranslator;
    words: WordProcessor;
    /** Wörter, die auf eine KI warten, ohne sie verarbeiten */
    processWaiting: (filter: { language: LearningLanguage }) => Promise<void>;
    /** Neue Wörter ab der höchsten ID davor zu DeepL, soweit sie keine Bedeutung haben */
    processNew: (language: LearningLanguage, after: number) => Promise<void>;
    autoImport: AutoImport;
    /** Woher Altersfreigaben kommen */
    ratingSources: () => RatingSources;
    /** Bei jeder Anfrage gelesen, der Admin kann den Schlüssel ändern */
    readonly deepl: DeeplClient | null;
    dictionaryService?: DictionaryService;
    toolsFor: ToolsFor;
  }) {
  const { db, auth, settings, dictionaryService, toolsFor } = deps;

  const run = async (reply: FastifyReply, action: () => unknown) => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof UserAdminError) return reply.code(error.status).send({ error: error.message });
      if (error instanceof LibraryError) return reply.code(error.status).send({ error: error.message });
      if (error instanceof CorrectionError) return reply.code(409).send({ error: error.message });
      if (error instanceof WordFileError) return reply.code(422).send({ error: error.message });
      if (error instanceof SettingsError) return reply.code(400).send({ error: error.message });
      if (error instanceof DeeplError || isRatingSourceError(error)) return reply.code(502).send({ error: error.message });
      if (error instanceof z.ZodError) return reply.code(400).send({ error: "Invalid request" });
      throw error;
    }
  };

  if (settings) {
    app.get("/api/admin/settings", async () => settings.describe());
    app.put("/api/admin/settings", (request, reply) =>
      run(reply, async () => {
        await settings.update(request.body);
        return settings.describe();
      }),
    );
    /** Tarif und verbrauchte Zeichen bei DeepL */
    app.get("/api/admin/deepl/usage", (_request, reply) =>
      run(reply, async () => {
        if (!settings.deepl) return reply.code(404).send({ error: "DeepL is not set up" });
        return settings.deepl.usage().catch((error: unknown) => {
          throw error instanceof DeeplError ? new SettingsError(error.message) : error;
        });
      }),
    );
  }

  /** Automatischer Import neuer Folgen aus Jellyfin: Stand und wartende Folgen */
  app.get("/api/admin/auto-import", () => deps.autoImport.status());
  /** Sofort suchen, der Stand kommt über GET */
  app.post("/api/admin/auto-import/check", async (_request, reply) => {
    void deps.autoImport.check({ retryNow: true });
    return reply.code(202).send(await deps.autoImport.status());
  });

  if (dictionaryService) {
    app.get("/api/admin/dictionary", () => dictionaryService.status());
    /** Lädt das neueste Wörterbuch im Hintergrund, der Stand kommt über GET. */
    app.post<{ Body: { language?: string } | null }>("/api/admin/dictionary/install", async (request, reply) => {
      const language = toLearningLanguage(request.body?.language ?? DEFAULT_LEARNING_LANGUAGE);
      if (!language) return reply.code(400).send({ error: "Unknown language" });
      if (!dictionaryService.install(language)) return reply.code(409).send({ error: "The dictionary is already being updated" });
      return reply.code(202).send(await dictionaryService.status());
    });
  }

  const processingLanguage = async (input: unknown, userId: number) =>
    z.object({ language: languageSchema.optional() }).parse(input ?? {}).language ?? (await getLearningLanguage(db, userId));

  app.get("/api/admin/words", (request, reply) => 
    run(reply, async () => {
      const { language = await getLearningLanguage(db, request.userId), ...options } = wordListSchema.parse(request.query);
      return await listWords(db, { ...options, language, native: await getNativeLanguage(db, request.userId) });
    }),
  );

  /** Stand der Verarbeitung aller Wörter, und was sie bei DeepL kosten würde */
  app.get("/api/admin/words/processing", (request, reply) =>
    run(reply, async () => await deps.words.status(await processingLanguage(request.query, request.userId))),
  );

  app.post("/api/admin/words/processing", (request, reply) =>
    run(reply, async () => {
      const language = await processingLanguage(request.body, request.userId);
      if (!(await toolsFor(language)).dictionary) return reply.code(409).send({ error: "No dictionary is installed" });
      if (!(await deps.words.processAll(language))) return reply.code(409).send({ error: "Words are already being processed" });
      return reply.code(202).send(await deps.words.status(language));
    }),
  );

  /** Alle Wörter oder die eines Titels oder einer Folge mit Bedeutungen und Sätzen als Datei, ohne Konten und Lernstand */
  app.get("/api/admin/words/export", (request, reply) =>
    run(reply, async () => {
      const scope = exportScopeSchema.parse(request.query);
      if (scope && !(await scopeExists(db, scope))) return reply.code(404).send({ error: "Not found" });
      // Nicht als Content-Encoding: Die Datei soll gepackt auf der Platte landen
      return reply.type("application/gzip").header("cache-control", "no-store").send(await exportWords(db, scope));
    }),
  );

  /** Liest einen Export oder eine Korrekturdatei ein. Ohne `apply=true` nur die Vorschau, gespeichert wird dann nichts. */
  app.post<{ Querystring: { apply?: string } }>("/api/admin/words/import", (request, reply) =>
    run(reply, async () => {
      const file = await request.file({ limits: { fileSize: MAX_WORD_FILE_BYTES } });
      if (!file) return reply.code(400).send({ error: "No file uploaded" });
      const apply = request.query.apply === "true";
      const result = await importWords(db, toolsFor, await readWordFile(await file.toBuffer()), { apply, settle: await getNativeLanguage(db, request.userId) });
      // Neue Bedeutungen machen Wörter lernbar
      if (apply) await syncStudies(db);
      return result;
    }),
  );

  /** Wörter, die auf eine KI warten, auch nur die eines Titels oder einer Folge, siehe vocabulary/ai-words.ts */
  app.get("/api/admin/words/ai", (request, reply) => run(reply, () => aiWordStatus(db, exportScopeSchema.parse(request.query))));

  /** Nimmt vorhandene Wörter zum Prüfen dazu, alle oder die eines Titels oder einer Folge, mit `onlyMissing` nur die ohne Bedeutung */
  app.post("/api/admin/words/ai", (request, reply) =>
    run(reply, async () => {
      const { language, onlyMissing } = z.object({ language: languageSchema, onlyMissing: z.boolean().default(false) }).parse(request.body);
      const scope = exportScopeSchema.parse(request.body);
      if (scope && !(await scopeExists(db, scope))) return reply.code(404).send({ error: "Not found" });
      return await chooseAiWords(db, language, await getNativeLanguage(db, request.userId), { scope, onlyMissing });
    }),
  );

  /** Ein Teil davon als Textdatei samt Anleitung für die KI, ohne `limit` alle */
  app.get("/api/admin/words/ai/export", (request, reply) =>
    run(reply, async () => {
      const { language, ...range } = z
        .object({ language: languageSchema, offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).optional() })
        .parse(request.query);
      const file = await exportAiWords(db, language, await getNativeLanguage(db, request.userId), { ...range, scope: exportScopeSchema.parse(request.query) });
      if (!file) return reply.code(404).send({ error: "No words are waiting" });
      return reply.type("text/plain; charset=utf-8").header("cache-control", "no-store").send(file);
    }),
  );

  /** Antwort der KI. Ändert nur wartende Wörter, ohne `apply` nur die Vorschau. */
  app.post("/api/admin/words/ai/import", { bodyLimit: MAX_AI_ANSWER_BYTES }, (request, reply) =>
    run(reply, async () => {
      const { answer, apply } = z.object({ answer: z.string(), apply: z.boolean().default(false) }).parse(request.body);
      const native = await getNativeLanguage(db, request.userId);
      const { done, skipped, ...file } = await readAiAnswer(db, answer, native);
      const result = await importWords(db, toolsFor, file, { apply });
      if (apply) {
        await finishAiWords(db, done, native);
        await syncStudies(db);
      }
      const count = (reason: string) => skipped.filter((word) => word.reason === reason).length;
      return {
        ...result,
        answered: [...done.values()].reduce((sum, ids) => sum + ids.size, 0),
        skipped: { ...result.skipped, notNew: count("notNew"), invalid: count("invalid") },
        skippedWords: [...result.skippedWords, ...skipped.slice(0, IMPORT_SHOWN)],
      };
    }),
  );

  /** Hakt wartende Wörter ab, die schon woanders geprüft wurden, alle oder die eines Titels oder einer Folge */
  app.post("/api/admin/words/ai/checked", (request, reply) =>
    run(reply, async () => {
      const { language } = z.object({ language: languageSchema }).parse(request.body);
      const scope = exportScopeSchema.parse(request.body);
      return { checked: await markChecked(db, language, await getNativeLanguage(db, request.userId), deps.processNew, scope) };
    }),
  );

  /** Nicht länger auf die KI warten: Neue Wörter, die im Wörterbuch fehlen, gehen an DeepL. Mit `chosen=true` nur die ausgewählten vorhandenen herausnehmen. */
  app.delete("/api/admin/words/ai", (request, reply) =>
    run(reply, async () => {
      const { language, chosen } = z.object({ language: languageSchema, chosen: z.literal("true").optional() }).parse(request.query);
      if (chosen) await dropChosenWords(db, language);
      else await deps.processWaiting({ language });
      return reply.code(204).send();
    }),
  );

  /** Entfernt mehrere Wörter auf einmal oder holt sie zurück. */
  app.patch("/api/admin/words", (request, reply) =>
    run(reply, async () => {
      const { ids, removed } = removeWordsSchema.parse(request.body);
      const changed = await setWordsRemoved(db, ids, removed);
      if (!removed) await syncStudies(db, { lemmaIds: ids });
      return { changed };
    }),
  );

  app.put<{ Params: { id: string } }>("/api/admin/words/:id", (request, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(request.params.id);
      const found = await updateWord(db, id, wordSchema.parse(request.body), await getNativeLanguage(db, request.userId));
      // Mit einer Bedeutung wird das Wort lernbar
      if (found) await syncStudies(db, { lemmaIds: [id] });
      return found ? reply.code(204).send() : reply.code(404).send({ error: "Word not found" });
    }),
  );

  const toolsForWord = async (id: number) => {
    const word = await db.select({ language: lemmas.language }).from(lemmas).where(eq(lemmas.id, id)).get();
    return word && (await toolsFor(word.language));
  };

  /** Falsch erkanntes Wort: Vorschau, welche Stellen eine Änderung betrifft und ob es das richtige Wort schon gibt */
  app.get<{ Params: { id: string } }>("/api/admin/words/:id/correction", (request, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(request.params.id);
      const tools = await toolsForWord(id);
      if (!tools) return reply.code(404).send({ error: "Word not found" });
      return await previewCorrection(db, tools, id, correctionSchema.parse(request.query), await getNativeLanguage(db, request.userId));
    }),
  );

  /** Ordnet die Stellen dem richtigen Wort zu. Antwortet mit beiden Wörtern, wie sie danach in der Liste stehen. */
  app.post<{ Params: { id: string } }>("/api/admin/words/:id/correction", (request, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(request.params.id);
      const input = correctionSchema
        .extend({ ...wordSchema.shape, pos: z.enum(correctablePos), skip: z.array(z.number().int()).max(1000), only: z.array(z.number().int()).max(1000).optional(), remember: z.boolean() })
        .parse(request.body);
      const native = await getNativeLanguage(db, request.userId);
      const tools = await toolsForWord(id);
      const result = tools && (await correctWord(db, tools, id, input, native));
      if (!result) return reply.code(404).send({ error: "Word not found" });
      await syncStudies(db, { lemmaIds: result.touched });
      const { language } = tools.tokenizer;
      const find = async (wordId: number) => (await listWords(db, { language, native, filter: "all", id: wordId })).words[0] ?? null;
      return { moved: result.moved, word: await find(id), target: await find(result.targetId) };
    }),
  );

  /** Meldungen zu einem Wort abhaken, ohne es zu ändern */
  app.delete<{ Params: { id: string } }>("/api/admin/words/:id/reports", (request, reply) =>
    run(reply, async () => {
      await dismissReports(db, [idSchema.parse(request.params.id)]);
      return reply.code(204).send();
    }),
  );

  /** Vorschlag aus dem Wörterbuch, auch für eine andere Schreibweise (z. B. 待つ für 待てる). */
  app.get("/api/admin/words/lookup", (request, reply) =>
    run(reply, async () => {
      const { word, pos, language = await getLearningLanguage(db, request.userId) } = z
        .object({ word: z.string().trim().min(1).max(100), pos: z.string(), language: languageSchema.optional() })
        .parse(request.query);
      const { dictionary } = await toolsFor(language);
      if (!dictionary) return reply.code(409).send({ error: "No dictionary is installed" });
      const entry = await dictionary.lookup(word, pos);
      const meanings = pickMeanings(
        (entry?.meanings ?? []).map(({ language, text }) => ({ language, meaning: text })),
        await getNativeLanguage(db, request.userId),
      );
      if (!meanings.length) return reply.code(404).send({ error: `"${word}" is not in the dictionary` });
      return { reading: entry!.reading, meanings };
    }),
  );

  /** Eine zufällige Videostelle zum Wort, mit `previous` (Untertitelzeile) möglichst eine andere als zuletzt. */
  app.get<{ Params: { id: string } }>("/api/admin/words/:id/scene", (request, reply) =>
    run(reply, async () => {
      const { previous } = z.object({ previous: z.coerce.number().int().optional() }).parse(request.query);
      return (await findScene(db, idSchema.parse(request.params.id), { previous })) ?? reply.code(404).send({ error: "No video for this word" });
    }),
  );

  /** Vorschlag von DeepL für ein Wort ohne Wörterbucheintrag, dazu seine Beispielsätze übersetzt. Gespeichert werden die Bedeutungen erst über PUT. */
  app.post<{ Params: { id: string } }>("/api/admin/words/:id/translation", (request, reply) =>
    run(reply, async () => {
      if (!deps.deepl) return reply.code(404).send({ error: "DeepL is not set up" });
      const translation = await deps.translator.word(deps.deepl, idSchema.parse(request.params.id), await getNativeLanguage(db, request.userId));
      return translation ?? reply.code(404).send({ error: "Word not found" });
    }),
  );

  app.get("/api/admin/version", async () => serverVersion());

  /** Zahlen über alle Nutzer. `timeZone` wie bei /api/stats. */
  app.get<{ Querystring: { timeZone?: string } }>("/api/admin/stats", async (request, reply) => {
    const timeZone = timeZoneFrom(request.query.timeZone);
    return timeZone ? await getServerStats(db, { timeZone }) : reply.code(400).send({ error: "Unknown time zone" });
  });

  app.get("/api/admin/users", () => listUsers(db));

  app.post("/api/admin/users", (request, reply) =>
    run(reply, async () => {
      const id = await createUser(db, auth, newUserSchema.parse(request.body));
      return reply.code(201).send({ id });
    }),
  );

  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", (request, reply) =>
    run(reply, async () => {
      const { isAdmin } = z.object({ isAdmin: z.boolean() }).parse(request.body);
      await setAdmin(db, request.userId, idSchema.parse(request.params.id), isAdmin);
      // Admins sehen alles, für alle anderen gilt ihr Zugriff
      await syncStudies(db, { userId: idSchema.parse(request.params.id) });
      return reply.code(204).send();
    }),
  );

  /** Welche Titel der Nutzer sehen darf */
  app.put<{ Params: { id: string } }>("/api/admin/users/:id/access", (request, reply) =>
    run(reply, async () => {
      const userId = idSchema.parse(request.params.id);
      if (!(await setAccess(db, userId, accessSchema.parse(request.body)))) return reply.code(404).send({ error: "User not found" });
      // Was gelernt wird und jetzt wieder sichtbar ist, kommt zurück in den Trainer
      await syncStudies(db, { userId });
      return reply.code(204).send();
    }),
  );

  /** Zugriff, mit dem neue Konten beginnen */
  app.get("/api/admin/default-access", async () => await getDefaultAccess(db));
  app.put("/api/admin/default-access", (request, reply) =>
    run(reply, async () => {
      await setDefaultAccess(db, accessSchema.parse(request.body));
      return await getDefaultAccess(db);
    }),
  );

  /** Alle Bibliotheken, auch leere, mit der Zahl ihrer Titel */
  app.get("/api/admin/libraries", async () => await listLibraries(db));

  app.post("/api/admin/libraries", (request, reply) =>
    run(reply, async () => reply.code(201).send(await createLibrary(db, librarySchema.parse(request.body).name))),
  );

  app.put<{ Params: { id: string } }>("/api/admin/libraries/:id", (request, reply) =>
    run(reply, async () => {
      await renameLibrary(db, idSchema.parse(request.params.id), librarySchema.parse(request.body).name);
      return reply.code(204).send();
    }),
  );

  /** Titel in eine andere Bibliothek verschieben */
  app.post<{ Params: { id: string } }>("/api/admin/libraries/:id/media", (request, reply) =>
    run(reply, async () => {
      const { mediaIds } = z.object({ mediaIds: z.array(z.int().positive()).min(1).max(10_000) }).parse(request.body);
      const moved = await moveMedia(db, mediaIds, idSchema.parse(request.params.id));
      // Für manche Nutzer sind die Titel damit neu sichtbar
      await syncStudies(db);
      return { moved };
    }),
  );

  /** Titel darin müssen mit `moveTo` in eine andere */
  app.delete<{ Params: { id: string } }>("/api/admin/libraries/:id", (request, reply) =>
    run(reply, async () => {
      const { moveTo } = z.object({ moveTo: idSchema.optional() }).parse(request.query);
      await deleteLibrary(db, idSchema.parse(request.params.id), moveTo);
      if (moveTo) await syncStudies(db);
      return reply.code(204).send();
    }),
  );

  app.get("/api/admin/titles", async () => await listTitles(db));

  /** Altersfreigabe von Hand setzen, null = wieder automatisch */
  app.put<{ Params: { id: string } }>("/api/admin/titles/:id/age-rating", (request, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(request.params.id);
      const { ageRating } = z.object({ ageRating: z.int().min(0).max(MAX_AGE).nullable() }).parse(request.body);
      if (!(await setAgeRating(db, id, ageRating))) return reply.code(404).send({ error: "Not found" });
      if (ageRating === null) {
        await refreshAgeRating(db, deps.ratingSources(), id).catch((error) => {
          // Ohne Quelle hat der Titel dann eben keine Freigabe
          if (!isRatingSourceError(error)) throw error;
        });
      }
      await syncStudies(db);
      return await listTitles(db);
    }),
  );

  /** Altersfreigaben aller Titel aus Jellyfin und von TMDB laden */
  app.post("/api/admin/titles/age-ratings", (_request, reply) =>
    run(reply, async () => {
      const changed = await refreshAgeRatings(db, deps.ratingSources());
      if (changed) await syncStudies(db);
      return { changed, titles: await listTitles(db) };
    }),
  );

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/password", (request, reply) =>
    run(reply, async () => {
      const { newPassword } = z.object({ newPassword: z.string() }).parse(request.body);
      await resetPassword(db, auth, request.userId, idSchema.parse(request.params.id), newPassword);
      return reply.code(204).send();
    }),
  );

  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", (request, reply) =>
    run(reply, async () => {
      await deleteUser(db, request.userId, idSchema.parse(request.params.id));
      return reply.code(204).send();
    }),
  );
}
