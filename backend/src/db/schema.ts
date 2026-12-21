import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  index,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),

  username: text("username").notNull().unique(),

  passwordHash: text("password_hash").notNull(),

  createdAt: integer("created_at", {
    mode: "timestamp",
  })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const media = sqliteTable("media", {
  id: integer("id").primaryKey({ autoIncrement: true }),

  title: text("title").notNull(),

  type: text("type").notNull(),

  language: text("language").notNull().default("ja"),

  createdAt: integer("created_at", {
    mode: "timestamp",
  })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const mediaUnits = sqliteTable(
  "media_units",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    mediaId: integer("media_id")
      .notNull()
      .references(() => media.id, {
        onDelete: "cascade",
      }),

    number: integer("number"),

    title: text("title"),

    type: text("type").notNull(),

    createdAt: integer("created_at", {
      mode: "timestamp",
    })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("media_units_media_id_idx").on(table.mediaId),
  ],
);

export const subtitles = sqliteTable(
  "subtitles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    mediaUnitId: integer("media_unit_id")
      .notNull()
      .references(() => mediaUnits.id, {
        onDelete: "cascade",
      }),

    number: integer("number").notNull(),

    startTime: integer("start_time").notNull(),

    endTime: integer("end_time").notNull(),

    text: text("text").notNull(),
  },
  (table) => [
    index("subtitles_media_unit_id_idx").on(
      table.mediaUnitId,
    ),

    uniqueIndex("subtitles_media_unit_number_idx").on(
      table.mediaUnitId,
      table.number,
    ),
  ],
);

export const vocabulary = sqliteTable(
  "vocabulary",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    surface: text("surface").notNull(),

    baseForm: text("base_form").notNull(),

    reading: text("reading"),

    pos: text("pos").notNull(),

    createdAt: integer("created_at", {
      mode: "timestamp",
    })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("vocabulary_surface_base_pos_idx").on(
      table.surface,
      table.baseForm,
      table.pos,
    ),
  ],
);

export const vocabularyMeanings = sqliteTable(
  "vocabulary_meanings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    vocabularyId: integer("vocabulary_id")
      .notNull()
      .references(() => vocabulary.id, {
        onDelete: "cascade",
      }),

    language: text("language").notNull(),

    meaning: text("meaning").notNull(),
  },
  (table) => [
    index("vocabulary_meanings_vocabulary_id_idx").on(
      table.vocabularyId,
    ),

    uniqueIndex("vocabulary_meanings_unique_idx").on(
      table.vocabularyId,
      table.language,
      table.meaning,
    ),
  ],
);

export const kanji = sqliteTable("kanji", {
  id: integer("id").primaryKey({ autoIncrement: true }),

  character: text("character").notNull().unique(),
});

export const vocabularyKanji = sqliteTable(
  "vocabulary_kanji",
  {
    vocabularyId: integer("vocabulary_id")
      .notNull()
      .references(() => vocabulary.id, {
        onDelete: "cascade",
      }),

    kanjiId: integer("kanji_id")
      .notNull()
      .references(() => kanji.id, {
        onDelete: "cascade",
      }),

    position: integer("position").notNull(),
  },
  (table) => [
    uniqueIndex("vocabulary_kanji_unique_idx").on(
      table.vocabularyId,
      table.kanjiId,
      table.position,
    ),

    index("vocabulary_kanji_vocabulary_id_idx").on(
      table.vocabularyId,
    ),

    index("vocabulary_kanji_kanji_id_idx").on(
      table.kanjiId,
    ),
  ],
);

export const vocabularyOccurrences = sqliteTable(
  "vocabulary_occurrences",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    vocabularyId: integer("vocabulary_id")
      .notNull()
      .references(() => vocabulary.id, {
        onDelete: "cascade",
      }),

    subtitleId: integer("subtitle_id")
      .notNull()
      .references(() => subtitles.id, {
        onDelete: "cascade",
      }),

    positionStart: integer("position_start").notNull(),

    positionEnd: integer("position_end").notNull(),
  },
  (table) => [
    index("vocabulary_occurrences_vocabulary_id_idx").on(
      table.vocabularyId,
    ),

    index("vocabulary_occurrences_subtitle_id_idx").on(
      table.subtitleId,
    ),

    index("vocabulary_occurrences_position_idx").on(
      table.subtitleId,
      table.positionStart,
    ),
  ],
);

export const learningProgress = sqliteTable(
  "learning_progress",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, {
        onDelete: "cascade",
      }),

    vocabularyId: integer("vocabulary_id")
      .notNull()
      .references(() => vocabulary.id, {
        onDelete: "cascade",
      }),

    status: text("status").notNull().default("new"),

    correctCount: integer("correct_count").notNull().default(0),

    wrongCount: integer("wrong_count").notNull().default(0),

    lastSeenAt: integer("last_seen_at", {
      mode: "timestamp",
    }),

    nextReviewAt: integer("next_review_at", {
      mode: "timestamp",
    }),
  },
  (table) => [
    uniqueIndex("learning_progress_user_vocabulary_idx").on(
      table.userId,
      table.vocabularyId,
    ),

    index("learning_progress_user_id_idx").on(
      table.userId,
    ),

    index("learning_progress_next_review_idx").on(
      table.userId,
      table.nextReviewAt,
    ),
  ],
);