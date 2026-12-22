import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import type { Auth } from "../auth/auth.js";
import type { Db } from "../db/index.js";
import { createUser, deleteUser, listUsers, resetPassword, setAdmin, UserAdminError } from "../users/admin.js";
import { SettingsError, type ServerSettings } from "./settings.js";

const idSchema = z.coerce.number().int().positive();
const newUserSchema = z.object({ username: z.string(), password: z.string(), isAdmin: z.boolean().default(false) });

/**
 * Server-Einstellungen und Benutzerverwaltung. Alles unter /api/admin/
 * ist nur für Administratoren, das prüft der Auth-Hook in app.ts.
 */
export function registerAdminRoutes(app: FastifyInstance, deps: { db: Db; auth: Auth; settings: ServerSettings | null }) {
  const { db, auth, settings } = deps;

  const run = async (reply: FastifyReply, action: () => unknown) => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof UserAdminError) return reply.code(error.status).send({ error: error.message });
      if (error instanceof SettingsError) return reply.code(400).send({ error: error.message });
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
  }

  app.get("/api/admin/users", async () => listUsers(db));

  app.post("/api/admin/users", (request, reply) =>
    run(reply, async () => {
      const id = await createUser(db, auth, newUserSchema.parse(request.body));
      return reply.code(201).send({ id });
    }),
  );

  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", (request, reply) =>
    run(reply, () => {
      const { isAdmin } = z.object({ isAdmin: z.boolean() }).parse(request.body);
      setAdmin(db, request.userId, idSchema.parse(request.params.id), isAdmin);
      return reply.code(204).send();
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
    run(reply, () => {
      deleteUser(db, request.userId, idSchema.parse(request.params.id));
      return reply.code(204).send();
    }),
  );
}
