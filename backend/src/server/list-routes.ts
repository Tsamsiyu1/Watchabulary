import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { learningModes } from "../db/schema.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { detailsSchema, exportList, importList, wordDetailsSchema } from "../lists/list-file.js";
import {
  addVocabulary,
  addWords,
  createList,
  deleteList,
  getLists,
  getListWords,
  ListError,
  MAX_WORDS_PER_LIST,
  removeListWord,
  updateList,
  updateListWord,
} from "../lists/lists.js";
import { getLearningMode } from "../users/settings.js";

const idSchema = z.coerce.number().int().positive();
const vocabularySchema = z.object({
  kind: z.enum(learningModes),
  // Mehrere Formen eines Wortes sind ein Eintrag, deshalb mehr als in eine Liste passen
  ids: z.array(idSchema).min(1).max(MAX_WORDS_PER_LIST * 4),
  mediaUnitId: idSchema.optional(),
});
const typedSchema = wordDetailsSchema.extend({ word: z.string().trim().min(1).max(100) });

/** Größte Datei beim Import. Eine volle Liste mit ausführlichen Bedeutungen liegt darunter. */
const MAX_LIST_BYTES = 10 * 1024 * 1024;

type ListParams = { Params: { id: string } };
type WordParams = { Params: { id: string; wordId: string } };

/** Eigene Vokabellisten. Jeder Nutzer sieht nur seine. */
export function registerListRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    tokenizer: Tokenizer;
    /** Bei jeder Anfrage gelesen, kann im laufenden Betrieb dazukommen */
    readonly dictionary: Dictionary | null;
  },
) {
  const { db } = deps;

  const run = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    try {
      return (await action()) ?? reply.code(204).send();
    } catch (error) {
      if (error instanceof ListError) return reply.code(error.status).send({ error: error.message });
      if (error instanceof z.ZodError) return reply.code(400).send({ error: "Invalid request" });
      throw error;
    }
  };

  app.get("/api/lists", async ({ userId }) => await getLists(db, userId, await getLearningMode(db, userId)));

  app.post("/api/lists", (request, reply) =>
    run(reply, async () => ({ id: await createList(db, request.userId, detailsSchema.parse(request.body)) })),
  );

  /** Datei eines anderen als neue Liste */
  app.post("/api/lists/import", { bodyLimit: MAX_LIST_BYTES }, (request, reply) =>
    run(reply, () => importList(db, deps, request.userId, request.body)),
  );

  app.get<ListParams>("/api/lists/:id", ({ userId, params }, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(params.id);
      const mode = await getLearningMode(db, userId);
      const items = await getListWords(db, userId, mode, id);
      return { ...(await getLists(db, userId, mode, id))[0], mode, items };
    }),
  );

  app.put<ListParams>("/api/lists/:id", ({ userId, params, body }, reply) =>
    run(reply, () => updateList(db, userId, idSchema.parse(params.id), detailsSchema.parse(body))),
  );

  app.delete<ListParams>("/api/lists/:id", ({ userId, params }, reply) => run(reply, () => deleteList(db, userId, idSchema.parse(params.id))));

  app.get<ListParams>("/api/lists/:id/export", ({ userId, params }, reply) =>
    run(reply, async () => {
      const file = await exportList(db, userId, idSchema.parse(params.id));
      const name = `${file.name.replace(/[\p{Cc}\p{Cs}\\/:*?"<>|]+/gu, " ").trim() || "list"}.watchabulary.json`;
      reply.header("content-type", "application/json; charset=utf-8");
      reply.header(
        "content-disposition",
        `attachment; filename="list.watchabulary.json"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      );
      return JSON.stringify(file, null, 2);
    }),
  );

  /** Ein getipptes Wort (`word`) oder Wörter aus einer Vokabelliste der App (`kind` und `ids`) */
  app.post<ListParams>("/api/lists/:id/words", ({ userId, params, body }, reply) =>
    run(reply, async () => {
      const id = idSchema.parse(params.id);
      const vocabulary = vocabularySchema.safeParse(body);
      if (vocabulary.success) return await addVocabulary(db, userId, id, vocabulary.data);
      const result = await addWords(db, deps, userId, id, [typedSchema.parse(body)]);
      if (result.added === 0) throw new ListError("This word is already in the list, or it is not Japanese", 409);
      return result;
    }),
  );

  app.put<WordParams>("/api/lists/:id/words/:wordId", ({ userId, params, body }, reply) =>
    run(reply, () => updateListWord(db, userId, idSchema.parse(params.id), idSchema.parse(params.wordId), wordDetailsSchema.parse(body))),
  );

  app.delete<WordParams>("/api/lists/:id/words/:wordId", ({ userId, params }, reply) =>
    run(reply, () => removeListWord(db, userId, idSchema.parse(params.id), idSchema.parse(params.wordId))),
  );
}
