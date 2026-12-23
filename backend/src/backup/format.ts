import { z } from "zod";

import { learningModes, newCardOrders, studyKinds } from "../db/schema.js";
import { DEFAULT_LEARNING_LANGUAGE, learningLanguages, nativeLanguages } from "../languages.js";
import { MAX_NEW_CARDS_PER_DAY } from "../users/settings.js";
import { progressStatuses } from "../users/users.js";

/**
 * Aufbau der Backup-Datei (JSON, gzip-komprimiert). Wörter, Serien und Folgen stehen mit Namen darin statt mit
 * IDs, damit sich ein Backup auch auf einem anderen Server wiederherstellen lässt.
 */
export const BACKUP_FORMAT = "watchabulary-backup";
/** Erhöhen, wenn ältere Versionen der App die Datei nicht mehr lesen könnten. Seit 2 gibt es andere Sprachen als Japanisch. */
export const BACKUP_VERSION = 2;

const integer = z.int().min(0).max(2_147_483_647);
const date = z.iso.datetime();
const text = z.string().max(500);

/** Karte von ts-fsrs. Geprüft wird, womit die App rechnet, der Rest bleibt erhalten. */
const card = z.looseObject({
  state: z.int().min(0).max(3),
  dueAt: date,
  lastReviewAt: date.nullish(),
  stability: z.number().min(0),
  difficulty: z.number().min(0),
  scheduledDays: z.number().min(0),
  reps: integer,
  lapses: integer,
});

const review = z.object({
  rating: z.int().min(1).max(4),
  state: z.int().min(0).max(3),
  reviewedAt: date,
  log: z.record(z.string(), z.unknown()),
});

/** Fehlt in Dateien aus der Zeit, als es nur Japanisch gab */
const language = z.enum(learningLanguages).default(DEFAULT_LEARNING_LANGUAGE);

const word = z.object({
  language,
  baseForm: text.min(1),
  pos: text.min(1),
  reading: text.nullable(),
  dictionaryForm: text.nullable(),
  jmdictId: text.nullable(),
  meanings: z.array(z.object({ language: text, text: z.string().max(5000) })),
  /** Nur beim Lernen einzelner Formen */
  form: z.object({ surface: text.min(1), grammar: z.array(text) }).nullable(),
  status: z.enum(progressStatuses),
  correctCount: integer,
  wrongCount: integer,
  lastSeenAt: date.nullable(),
  addedAt: date.nullable(),
  card: card.nullable(),
  reviews: z.array(review),
});

const study = z.object({
  language,
  title: z.string(),
  type: z.string(),
  kind: z.enum(studyKinds),
  season: integer.nullable(),
  /** Nur bei kind "episode" */
  number: integer.nullable(),
});

export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.union([z.literal(1), z.literal(BACKUP_VERSION)]),
  createdAt: date,
  settings: z.object({
    learningMode: z.enum(learningModes),
    newCardsPerDay: z.int().min(0).max(MAX_NEW_CARDS_PER_DAY),
    newCardOrder: z.enum(newCardOrders),
    largePlayer: z.boolean(),
    /** Fehlen, solange nichts gewählt war */
    nativeLanguage: z.enum(nativeLanguages).optional(),
    learningLanguage: z.enum(learningLanguages).optional(),
  }),
  studies: z.array(study),
  words: z.array(word),
});

export type Backup = z.infer<typeof backupSchema>;
export type BackupWord = Backup["words"][number];
export type BackupStudy = Backup["studies"][number];
