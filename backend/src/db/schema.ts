import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

/**
 * Wie gelernt wird:
 * - "form":  jede Form einzeln, so wie sie im Text steht (食べました, 食べて, ...)
 * - "lemma": nur die Grundform (食べる), alle Formen zählen zusammen
 */
export const learningModes = ["form", "lemma"] as const;
export type LearningMode = (typeof learningModes)[number];

/**
 * Nutzer. Ein Konto hat ein eigenes Passwort, eine Jellyfin-Verknüpfung
 * oder beides. Nur-Jellyfin-Konten haben kein Passwort.
 */
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  displayName: text("display_name"),
  /** scrypt-Hash, siehe auth/password.ts; leer bei reinen Jellyfin-Konten */
  passwordHash: text("password_hash").notNull().default(""),
  learningMode: text("learning_mode", { enum: learningModes })
    .notNull()
    .default("form"),
  /** Jellyfin-Nutzer-ID auf dem konfigurierten Server */
  jellyfinUserId: text("jellyfin_user_id"),
  /** Zugriffstoken für Jellyfin (Bibliothek, Untertitel, Video) */
  jellyfinToken: text("jellyfin_token"),
  createdAt: createdAt(),
}, (table) => [uniqueIndex("users_jellyfin_user_id_idx").on(table.jellyfinUserId)]);

/** Angemeldete Sitzungen. Gespeichert wird nur der SHA-256-Hash des Cookie-Tokens. */
export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export const media = sqliteTable(
  "media",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    /** z. B. "anime", "series", "movie" */
    type: text("type").notNull(),
    language: text("language").notNull().default("ja"),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("media_title_type_idx").on(table.title, table.type)],
);

export const mediaUnits = sqliteTable(
  "media_units",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    mediaId: integer("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    /** Staffel, bei Filmen leer */
    season: integer("season"),
    /** Episodennummer, bei Filmen leer */
    number: integer("number"),
    title: text("title"),
    /** z. B. "episode", "movie" */
    type: text("type").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("media_units_media_id_idx").on(table.mediaId),
    uniqueIndex("media_units_media_season_number_idx").on(
      table.mediaId,
      table.season,
      table.number,
    ),
  ],
);

export const subtitles = sqliteTable(
  "subtitles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    mediaUnitId: integer("media_unit_id")
      .notNull()
      .references(() => mediaUnits.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    /** Millisekunden */
    startTime: integer("start_time").notNull(),
    /** Millisekunden */
    endTime: integer("end_time").notNull(),
    text: text("text").notNull(),
  },
  (table) => [
    index("subtitles_media_unit_id_idx").on(table.mediaUnitId),
    uniqueIndex("subtitles_media_unit_number_idx").on(
      table.mediaUnitId,
      table.number,
    ),
    index("subtitles_media_unit_start_idx").on(
      table.mediaUnitId,
      table.startTime,
    ),
  ],
);

/** Grundform eines Wortes, z. B. 食べる. */
export const lemmas = sqliteTable(
  "lemmas",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    baseForm: text("base_form").notNull(),
    pos: text("pos").notNull(),
    reading: text("reading"),
    jmdictId: text("jmdict_id"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("lemmas_base_form_pos_idx").on(table.baseForm, table.pos),
  ],
);

export const lemmaMeanings = sqliteTable(
  "lemma_meanings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    lemmaId: integer("lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    /** JMdict-Sprachcode, z. B. "ger", "eng" */
    language: text("language").notNull(),
    meaning: text("meaning").notNull(),
    /** Reihenfolge aus dem Wörterbuch (wichtigste zuerst) */
    position: integer("position").notNull().default(0),
  },
  (table) => [
    index("lemma_meanings_lemma_id_idx").on(table.lemmaId),
    uniqueIndex("lemma_meanings_unique_idx").on(
      table.lemmaId,
      table.language,
      table.meaning,
    ),
  ],
);

/**
 * Konkrete Form, wie sie im Text vorkommt, z. B. 食べました.
 * `grammar` enthält die erkannten Grammatik-Merkmale als JSON-Array
 * (z. B. ["polite","past"]), siehe lib/japanese/grammar.ts.
 */
export const wordForms = sqliteTable(
  "word_forms",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    lemmaId: integer("lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    surface: text("surface").notNull(),
    grammar: text("grammar", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    createdAt: createdAt(),
  },
  (table) => [
    index("word_forms_lemma_id_idx").on(table.lemmaId),
    uniqueIndex("word_forms_lemma_surface_idx").on(table.lemmaId, table.surface),
  ],
);

/** Wo eine Form in einem Untertitel vorkommt (UTF-16-Offsets in `subtitles.text`). */
export const occurrences = sqliteTable(
  "occurrences",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    formId: integer("form_id")
      .notNull()
      .references(() => wordForms.id, { onDelete: "cascade" }),
    subtitleId: integer("subtitle_id")
      .notNull()
      .references(() => subtitles.id, { onDelete: "cascade" }),
    positionStart: integer("position_start").notNull(),
    positionEnd: integer("position_end").notNull(),
  },
  (table) => [
    index("occurrences_form_id_idx").on(table.formId),
    uniqueIndex("occurrences_subtitle_position_idx").on(
      table.subtitleId,
      table.positionStart,
    ),
  ],
);

export const kanji = sqliteTable("kanji", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  character: text("character").notNull().unique(),
});

export const lemmaKanji = sqliteTable(
  "lemma_kanji",
  {
    lemmaId: integer("lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    kanjiId: integer("kanji_id")
      .notNull()
      .references(() => kanji.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (table) => [
    uniqueIndex("lemma_kanji_unique_idx").on(
      table.lemmaId,
      table.kanjiId,
      table.position,
    ),
    index("lemma_kanji_kanji_id_idx").on(table.kanjiId),
  ],
);

/**
 * Lernstand eines Nutzers. Je nach Lernmodus bezieht sich ein Eintrag
 * entweder auf eine Grundform (`lemma_id`) oder auf eine Form (`form_id`),
 * nie auf beides.
 */
export const learningProgress = sqliteTable(
  "learning_progress",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lemmaId: integer("lemma_id").references(() => lemmas.id, {
      onDelete: "cascade",
    }),
    formId: integer("form_id").references(() => wordForms.id, {
      onDelete: "cascade",
    }),
    /** "new" | "learning" | "known" | "ignored" */
    status: text("status").notNull().default("new"),
    correctCount: integer("correct_count").notNull().default(0),
    wrongCount: integer("wrong_count").notNull().default(0),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
    nextReviewAt: integer("next_review_at", { mode: "timestamp" }),
  },
  (table) => [
    check(
      "learning_progress_one_target",
      sql`(${table.lemmaId} IS NULL) <> (${table.formId} IS NULL)`,
    ),
    uniqueIndex("learning_progress_user_lemma_idx")
      .on(table.userId, table.lemmaId)
      .where(sql`${table.lemmaId} IS NOT NULL`),
    uniqueIndex("learning_progress_user_form_idx")
      .on(table.userId, table.formId)
      .where(sql`${table.formId} IS NOT NULL`),
    index("learning_progress_next_review_idx").on(
      table.userId,
      table.nextReviewAt,
    ),
  ],
);
