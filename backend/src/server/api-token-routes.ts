import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { isTimeZone } from "../reminders/local-time.js";
import { getAccountStats } from "../stats/account-stats.js";
import { createApiToken, deleteApiToken, findApiToken, getApiToken } from "../users/api-token.js";

/** Die einzige Adresse, die ein API-Token annimmt */
export const ACCOUNT_STATS_PATH = "/api/v1/stats";

const createSchema = z.object({ timeZone: z.string().max(100).refine(isTimeZone, "Unknown time zone") });

export function registerApiTokenRoutes(app: FastifyInstance, { db }: { db: Db }) {
  /** Ist der Zugriff eingeschaltet, und seit wann? Das Token selbst kennt der Server nicht mehr. */
  app.get("/api/token", async (request) => ({ token: await getApiToken(db, request.userId) }));

  /** Einschalten oder neu erzeugen */
  app.post("/api/token", async (request, reply) => {
    const { data, error } = createSchema.safeParse(request.body);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    return reply.code(201).header("cache-control", "no-store").send(await createApiToken(db, request.userId, data.timeZone));
  });

  app.delete("/api/token", async (request, reply) => {
    await deleteApiToken(db, request.userId);
    return reply.code(204).send();
  });

  /** Nur im Header, nicht in der Adresse: URLs landen in den Protokollen von Proxys. */
  app.get(ACCOUNT_STATS_PATH, async (request, reply) => {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
    const owner = token ? await findApiToken(db, token) : null;
    if (!owner) return reply.code(401).header("www-authenticate", "Bearer").send({ error: "Invalid or missing API token" });
    reply.header("cache-control", "no-store");
    return await getAccountStats(db, owner.userId, owner);
  });
}
