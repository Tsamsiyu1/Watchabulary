import { z } from "zod";

import { learningModes, newCardOrders, studyKinds, themes, type ExamTaskType, type ThemeColors } from "../db/schema.js";
import { DEFAULT_LEARNING_LANGUAGE, learningLanguages, nativeLanguages } from "../languages.js";
import { MAX_WORDS_PER_LIST } from "../lists/lists.js";
import { isExamTasks, isThemeColors, MAX_NEW_CARDS_PER_DAY } from "../users/settings.js";
import { progressStatuses } from "../users/users.js";

/**
 * Aufbau der Backup-Datei (JSON, gzip-komprimiert). Wörter, Serien und Folgen stehen mit Namen darin statt mit
 * IDs, damit sich ein Backup auch auf einem anderen Server wiederherstellen lässt.
 */
export const BACKUP_FORMAT = "watchabulary-backup";
/** Erhöhen, wenn ältere Versionen der App die Datei nicht mehr lesen könnten. Seit 2 gibt es andere Sprachen als Japanisch, seit 3 das Hörverständnis als Lernmethode, seit 4 auch mit Video. */
export const BACKUP_VERSION = 4;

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

/** Grundform, ohne Sprache */
const lemma = z.object({
  baseForm: text.min(1),
  pos: text.min(1),
  reading: text.nullable(),
  dictionaryForm: text.nullable(),
  jmdictId: text.nullable(),
  meanings: z.array(z.object({ language: text, text: z.string().max(5000) })),
});

const word = lemma.extend({
  language,
  /** Nur beim Lernen einzelner Formen */
  form: z.object({ surface: text.min(1), grammar: z.array(text) }).nullable(),
  status: z.enum(progressStatuses),
  correctCount: integer,
  wrongCount: integer,
  lastSeenAt: date.nullable(),
  addedAt: date.nullable(),
  card: card.nullable(),
  /** Fehlt in Sicherungen aus der Zeit vor der Prüfung */
  examPassedAt: date.nullable().optional(),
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

const list = z.object({
  language,
  name: text.min(1),
  description: z.string().max(5000),
  author: text,
  createdAt: date,
  words: z
    .array(
      z.object({
        lemma,
        /** Nur was die Liste selbst angibt, null = wie beim Wort */
        reading: text.nullable(),
        meanings: z.array(z.string().max(5000)).nullable(),
        note: z.string().max(5000),
        source: z.object({ title: z.string(), season: integer.nullable(), episode: integer.nullable() }).nullable(),
      }),
    )
    .max(MAX_WORDS_PER_LIST),
});

export const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(BACKUP_VERSION)]),
  createdAt: date,
  settings: z.object({
    learningMode: z.enum(learningModes),
    newCardsPerDay: z.int().min(0).max(MAX_NEW_CARDS_PER_DAY),
    newCardOrder: z.enum(newCardOrders),
    largePlayer: z.boolean(),
    /** Fehlen, solange nichts gewählt war */
    nativeLanguage: z.enum(nativeLanguages).optional(),
    learningLanguage: z.enum(learningLanguages).optional(),
    /** Fehlen in älteren Dateien */
    theme: z.enum(themes).optional(),
    themeColors: z.custom<ThemeColors>(isThemeColors).optional(),
    progressPositions: z.boolean().optional(),
    examTasks: z.custom<ExamTaskType[]>(isExamTasks).optional(),
    newWordRounds: z.boolean().optional(),
  }),
  studies: z.array(study),
  words: z.array(word),
  /** Eigene Vokabellisten. Fehlen in älteren Dateien, ältere Server übergehen sie. */
  lists: z.array(list).default([]),
});

export type Backup = z.infer<typeof backupSchema>;
export type BackupLemma = z.infer<typeof lemma>;
export type BackupList = Backup["lists"][number];
export type BackupWord = Backup["words"][number];
export type BackupStudy = Backup["studies"][number];
