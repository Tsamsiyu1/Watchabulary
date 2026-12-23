import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { isTimeZone } from "../reminders/local-time.js";
import { isPushEndpoint, type PushSender } from "../reminders/push.js";
import { getDevice, removeDevice, saveDevice, testMessage } from "../reminders/reminders.js";
import { getNativeLanguage } from "../users/settings.js";

const endpoint = z.string().max(2000).refine(isPushEndpoint, "This browser uses a push service that is not supported");
const key = (bytes: number) => z.string().max(200).refine((value) => Buffer.from(value, "base64url").length === bytes, "Invalid key");

const deviceSchema = z.object({
  endpoint,
  keys: z.object({ p256dh: key(65), auth: key(16) }),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must look like 18:00"),
  timeZone: z.string().max(100).refine(isTimeZone, "Unknown time zone"),
});
const endpointSchema = z.object({ endpoint });

/**
 * Erinnerungen an fällige Karten, je Gerät. Die Adresse beim Push-Dienst steht immer im Body und nie in der URL:
 * Wer sie kennt, erkennt das Gerät wieder, und URLs landen in den Protokollen von Proxys.
 */
export function registerPushRoutes(app: FastifyInstance, { db, push }: { db: Db; push: PushSender }) {
  app.get("/api/push", async () => ({ publicKey: await push.publicKey() }));

  /** Ist die Erinnerung auf diesem Gerät eingeschaltet, und für wann? */
  app.post("/api/push/device", async (request, reply) => {
    const { data, error } = endpointSchema.safeParse(request.body);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    const device = await getDevice(db, request.userId, data.endpoint);
    return { reminder: device ? { time: device.remindAt, timeZone: device.timeZone } : null };
  });

  app.put("/api/push/device", async (request, reply) => {
    const { data, error } = deviceSchema.safeParse(request.body);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    const { endpoint, keys, time, timeZone } = data;
    await saveDevice(db, request.userId, { endpoint, ...keys }, { time, timeZone });
    return { reminder: { time, timeZone } };
  });

  app.delete("/api/push/device", async (request, reply) => {
    const { data, error } = endpointSchema.safeParse(request.body);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    await removeDevice(db, request.userId, data.endpoint);
    return reply.code(204).send();
  });

  app.post("/api/push/test", async (request, reply) => {
    const { data, error } = endpointSchema.safeParse(request.body);
    if (error) return reply.code(400).send({ error: error.issues[0].message });
    const device = await getDevice(db, request.userId, data.endpoint);
    if (!device) return reply.code(404).send({ error: "Reminders are off on this device" });
    try {
      const result = await push.send(device, testMessage(await getNativeLanguage(db, request.userId)));
      if (result === "sent") return reply.code(204).send();
    } catch (error) {
      request.log.warn({ err: error }, "Test notification failed");
      return reply.code(502).send({ error: "The push service of your browser could not be reached. Please try again." });
    }
    await removeDevice(db, request.userId, device.endpoint);
    return reply.code(410).send({ error: "This device no longer accepts notifications. Turn the reminder on again." });
  });
}
