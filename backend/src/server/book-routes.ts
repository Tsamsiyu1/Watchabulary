import type { FastifyInstance, FastifyReply, onRequestAsyncHookHandler } from "fastify";
import { z } from "zod";

import { BookOrbitError, type BookOrbitClient } from "../bookorbit/client.js";
import type { Db } from "../db/index.js";
import { BookConflictError, importBook, type ImportBookInput } from "../import/import-book.js";
import { NoJapaneseTextError } from "../import/import-subtitles.js";
import { toCover } from "../lib/books/cover.js";
import { parseBook } from "../lib/books/parse.js";
import { BookFileError } from "../lib/books/types.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { getCover, mediaByBookOrbitId } from "../media/media.js";

/** Bücher mit vielen Bildern sind groß, Text allein wären ein paar Megabyte */
const MAX_BOOK_BYTES = 100 * 1024 * 1024;

const idSchema = z.coerce.number().int().positive();
const searchSchema = z.object({ search: z.string().default(""), page: z.coerce.number().int().min(0).max(100_000).default(0) });
const importSchema = z.object({ bookId: z.number().int().positive(), fileId: z.number().int().positive().optional(), replace: z.boolean().default(false) });

/** Bücher aus Dateien und aus BookOrbit */
export function registerBookRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    tokenizer: Tokenizer;
    /** Bei jeder Anfrage gelesen, kann im laufenden Betrieb dazukommen */
    readonly dictionary: Dictionary | null;
    /** Bei jeder Anfrage gelesen, der Admin kann die Verbindung ändern */
    readonly bookorbit: BookOrbitClient | null;
    requireAdmin: onRequestAsyncHookHandler;
  },
) {
  const { db, tokenizer, requireAdmin } = deps;

  const run = async (reply: FastifyReply, action: () => Promise<unknown>) => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof BookConflictError) return reply.code(409).send({ error: error.message, mediaId: error.mediaId });
      if (error instanceof BookFileError || error instanceof NoJapaneseTextError) return reply.code(422).send({ error: error.message });
      if (error instanceof BookOrbitError) return reply.code(502).send({ error: error.message });
      if (error instanceof z.ZodError) return reply.code(400).send({ error: "Invalid request" });
      throw error;
    }
  };

  /** Bilder aus Büchern und von BookOrbit: nur als Bild anzeigen, nie als etwas anderes */
  const sendImage = (reply: FastifyReply, image: { contentType: string; data: Uint8Array } | null, maxAge: number) => {
    if (!image) return reply.code(404).send({ error: "No image" });
    return reply
      .header("content-type", image.contentType)
      .header("x-content-type-options", "nosniff")
      .header("cache-control", `private, max-age=${maxAge}`)
      .send(Buffer.from(image.data));
  };

  const save = (input: ImportBookInput) => importBook(db, tokenizer, deps.dictionary, input);

  app.post("/api/books/import", { onRequest: requireAdmin }, async (request, reply) => {
    const file = await request.file({ limits: { fileSize: MAX_BOOK_BYTES } });
    if (!file) return reply.code(400).send({ error: "No file uploaded" });
    const data = await file.toBuffer();
    const field = (name: string) => {
      const value = file.fields[name];
      return value && !Array.isArray(value) && value.type === "field" ? String(value.value).trim() : "";
    };
    return await run(reply, async () => {
      const book = parseBook(data);
      // Ohne Titel in der Datei hilft der Dateiname
      const title = field("title") || book.title || file.filename.replace(/\.[^.]*$/, "");
      return reply.code(201).send(await save({ book, title, replace: field("replace") === "true" }));
    });
  });

  app.get<{ Params: { id: string } }>("/api/media/:id/cover", (request, reply) =>
    // Die Adresse enthält die Prüfsumme des Bilds und ändert sich mit ihm
    run(reply, async () => sendImage(reply, await getCover(db, idSchema.parse(request.params.id), request.userId), 31_536_000)),
  );

  // --- BookOrbit -------------------------------------------------------

  const connected = () => {
    if (!deps.bookorbit) throw new BookOrbitError("BookOrbit is not set up");
    return deps.bookorbit;
  };

  app.get("/api/bookorbit/books", { onRequest: requireAdmin }, (request, reply) =>
    run(reply, async () => {
      const { search, page } = searchSchema.parse(request.query);
      const { books, total } = await connected().search(search, page);
      const imported = await mediaByBookOrbitId(db, books.map((book) => book.id));
      return { total, books: books.map((book) => ({ ...book, mediaId: imported.get(book.id) ?? null })) };
    }),
  );

  app.get<{ Params: { id: string } }>("/api/bookorbit/books/:id/cover", { onRequest: requireAdmin }, (request, reply) =>
    run(reply, async () => sendImage(reply, toCover(await connected().cover(idSchema.parse(request.params.id))), 3600)),
  );

  app.post("/api/bookorbit/import", { onRequest: requireAdmin }, (request, reply) =>
    run(reply, async () => {
      const { bookId, fileId, replace } = importSchema.parse(request.body);
      const client = connected();
      const imported = (await mediaByBookOrbitId(db, [bookId])).get(bookId);
      const entry = await client.book(bookId);
      if (!entry) return reply.code(404).send({ error: "This book is no longer in BookOrbit" });
      // Vor dem Herunterladen
      if (imported !== undefined && !replace) throw new BookConflictError(imported, entry.title);
      const file = fileId === undefined ? entry.files[0] : entry.files.find((f) => f.id === fileId);
      if (!file) return reply.code(422).send({ error: "This book has no EPUB or MOBI file in BookOrbit" });
      const book = parseBook(await client.download(file.id, MAX_BOOK_BYTES));
      const cover = book.cover ? null : toCover(await client.cover(bookId).catch(() => null));
      const result = await save({ book, title: entry.title, author: entry.authors.join(", "), cover, bookorbitId: bookId, replace });
      return reply.code(201).send(result);
    }),
  );
}
