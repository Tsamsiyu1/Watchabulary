import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { DEFAULT_LEARNING_LANGUAGE, learningLanguages, nativeLanguages } from "../languages.js";
import type { ReminderSettings, ReminderState } from "../reminders/settings.js";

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

const timestamp = (name: string) => integer(name, { mode: "timestamp" });

/**
 * Nutzer. Die Tabellen users, sessions, accounts und verifications
 * gehören zu Better Auth (siehe auth/auth.ts). Ein Konto meldet sich mit
 * Passwort an (accounts.provider_id = "credential"), über Jellyfin
 * (provider_id = "jellyfin") oder mit beidem.
 */
export const newCardOrders = ["appearance", "easy", "common"] as const;
export type NewCardOrder = (typeof newCardOrders)[number];

/** Darstellung: wie im Betriebssystem, hell, dunkel oder mit eigenen Farben (`theme_colors`). */
export const themes = ["system", "light", "dark", "custom"] as const;
export type Theme = (typeof themes)[number];
/** Eigene Farben als #rrggbb. Schrift, Karten und Linien leitet das Frontend daraus ab. */
export interface ThemeColors {
  background: string;
  accent: string;
}

/**
 * Lernmethoden: Aufgaben in Prüfung, Auffrischen und Runden mit neuen Wörtern (review/exam.ts). gap: Lückentext zum
 * Tippen, choice: Multiple Choice, listenWord: Szene hören und das fehlende Wort tippen, listenSentence: Satz nur hören
 * und seine Bedeutung wählen, watchWord und watchSentence: dasselbe mit Bild
 */
export const examTaskTypes = ["gap", "choice", "listenWord", "listenSentence", "watchWord", "watchSentence"] as const;
export type ExamTaskType = (typeof examTaskTypes)[number];

export const loginMethods = ["password", "oidc", "jellyfin"] as const;
export type LoginMethod = (typeof loginMethods)[number];

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Anzeigename */
  name: text("name").notNull().default(""),
  /**
   * Better Auth verlangt eine E-Mail. Watchabulary meldet mit Benutzernamen
   * an, deshalb steht hier ohne echte Adresse ein Platzhalter (…@users.invalid).
   */
  email: text("email").unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  /** Kleingeschrieben, eindeutig, zum Anmelden */
  username: text("username").notNull().unique(),
  /** Benutzername wie eingegeben */
  displayUsername: text("display_username"),
  learningMode: text("learning_mode", { enum: learningModes })
    .notNull()
    .default("form"),
  /** Eigene Sprache und Lernsprache, leer = noch nicht gewählt. Danach fragt das Frontend nach der ersten Anmeldung. */
  nativeLanguage: text("native_language", { enum: nativeLanguages }),
  learningLanguage: text("learning_language", { enum: learningLanguages }),
  /** Administrator: das erste Konto, angelegt bei der Einrichtung */
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  /** Höchstens so viele neue Karten pro Tag im Vokabeltrainer */
  newCardsPerDay: integer("new_cards_per_day").notNull().default(20),
  /** Heute zusätzlich zum Tageslimit gewünschte neue Karten, gilt nur am Tag von extraNewCardsAt */
  extraNewCards: integer("extra_new_cards").notNull().default(0),
  extraNewCardsAt: timestamp("extra_new_cards_at"),
  /** Reihenfolge neuer Karten: wie sie vorkommen, nach Stufe (N5 bzw. A1 zuerst) oder die häufigsten zuerst */
  newCardOrder: text("new_card_order", { enum: newCardOrders }).notNull().default("appearance"),
  /** Video im Trainer über die ganze Breite der Karte */
  largePlayer: integer("large_player", { mode: "boolean" }).notNull().default(false),
  theme: text("theme", { enum: themes }).notNull().default("system"),
  /** Bleibt stehen, wenn jemand wieder hell oder dunkel wählt. Leer = noch nie eigene Farben gewählt */
  themeColors: text("theme_colors", { mode: "json" }).$type<ThemeColors>(),
  /** Fortschrittsbalken zeigen, wo in der Folge die gelernten Wörter liegen, statt sich von links zu füllen */
  progressPositions: integer("progress_positions", { mode: "boolean" }).notNull().default(true),
  /** Gewünschte Lernmethoden, leer = alle */
  examTasks: text("exam_tasks", { mode: "json" }).$type<ExamTaskType[]>(),
  /** Neue Wörter in Runden mit wechselnden Aufgaben lernen (review/new-word-round.ts) statt als einzelne Karten */
  newWordRounds: integer("new_word_rounds", { mode: "boolean" }).notNull().default(true),
  /** Einstellungen und Tutorial nach der ersten Anmeldung sind durch. Bis dahin zeigt das Frontend sie zuerst. */
  setupDone: integer("setup_done", { mode: "boolean" }).notNull().default(false),
  /** Letzte Anmeldung und womit, bleibt anders als die Sitzung nach dem Abmelden stehen */
  lastLoginAt: timestamp("last_login_at"),
  lastLoginMethod: text("last_login_method", { enum: loginMethods }),
  /** Zugriff auf Medien, siehe users/access.ts: alle Bibliotheken oder nur die in user_libraries */
  allLibraries: integer("all_libraries", { mode: "boolean" }).notNull().default(true),
  /** Nur Titel mit einer Altersfreigabe bis zu diesem Alter, leer = alle */
  maxAge: integer("max_age"),
  /** Mit maxAge: auch Titel ohne Altersfreigabe */
  allowUnrated: integer("allow_unrated", { mode: "boolean" }).notNull().default(false),
  /** Darf ganze Folgen und Filme schauen, nicht nur Szenen */
  watchVideos: integer("watch_videos", { mode: "boolean" }).notNull().default(false),
  /** Darf den Anki-Export mit Ton und Bild nutzen */
  exportMedia: integer("export_media", { mode: "boolean" }).notNull().default(true),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at")
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Vom Admin gesetzte Server-Einstellungen (siehe server/settings.ts). */
export const serverSettings = sqliteTable("server_settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
});

/** Übersetzungen von Untertitelzeilen und Wörtern darin (DeepL), damit jede nur einmal angefragt wird. */
export const lineTranslations = sqliteTable(
  "line_translations",
  {
    subtitleId: integer("subtitle_id")
      .notNull()
      .references(() => subtitles.id, { onDelete: "cascade" }),
    /** Wort für sich, oder `<w>von:bis</w>` für die ganze Zeile mit dem Wort an dieser Stelle markiert. Leer = Zeile ohne Markierung, aus älteren Versionen */
    surface: text("surface").notNull(),
    language: text("language").notNull(),
    translation: text("translation").notNull(),
  },
  (table) => [primaryKey({ columns: [table.subtitleId, table.surface, table.language] })],
);

/** Angemeldete Sitzungen (Better Auth). */
export const sessions = sqliteTable(
  "sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    token: text("token").notNull().unique(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

/**
 * Anmeldewege eines Nutzers (Better Auth): "credential" mit Passwort-Hash
 * oder "jellyfin" mit Jellyfin-Nutzer-ID und Zugriffstoken.
 */
export const accounts = sqliteTable(
  "accounts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
    uniqueIndex("accounts_provider_account_idx").on(table.providerId, table.accountId),
  ],
);

/** Kurzlebige Tokens von Better Auth (z. B. für Passwort-Reset). */
export const verifications = sqliteTable(
  "verifications",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

export const ageRatingSources = ["manual", "jellyfin", "tmdb"] as const;
export type AgeRatingSource = (typeof ageRatingSources)[number];

/** media.type und media_units.type von Büchern: Das Buch ist das Werk, seine Kapitel sind die Folgen. */
export const BOOK = "book";
export const BOOK_UNIT = "chapter";

/**
 * Bibliotheken, in die der Admin die Titel einsortiert. Sie bestimmen, was zusammen steht und wer es sieht. Was ein
 * Titel ist (Serie, Film, Buch), steht unabhängig davon in media.type.
 */
export const libraries = sqliteTable("libraries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Leer bei den mitgelieferten, solange sie niemand umbenannt hat. Dann übersetzt das Frontend den Namen zu `type`. */
  name: text("name"),
  /** media.type, für den die Bibliothek beim Import vorgeschlagen wird. Leer bei selbst angelegten. */
  type: text("type").unique(),
  createdAt: createdAt(),
});

export const media = sqliteTable(
  "media",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    /** z. B. "anime", "series", "movie", "book" */
    type: text("type").notNull(),
    /** Ist immer gesetzt. NOT NULL ließe sich in SQLite nur mit einer neuen Tabelle nachrüsten. */
    libraryId: integer("library_id").references(() => libraries.id),
    language: text("language", { enum: learningLanguages }).notNull().default(DEFAULT_LEARNING_LANGUAGE),
    /** Serie bzw. Film in Jellyfin (für Poster) */
    jellyfinItemId: text("jellyfin_item_id"),
    /** Eintrag bei TMDB ("tv" oder "movie") und Posterpfad (image.tmdb.org) */
    tmdbType: text("tmdb_type"),
    tmdbId: integer("tmdb_id"),
    tmdbPosterPath: text("tmdb_poster_path"),
    /** Nur bei Büchern */
    author: text("author"),
    /** Buch in BookOrbit, aus dem importiert wurde */
    bookorbitId: integer("bookorbit_id"),
    /** Prüfsumme des Titelbilds in media_covers, leer = keins. Steht hier, damit die Bibliothek die Bilder nicht laden muss. */
    coverVersion: text("cover_version"),
    /** Altersfreigabe in Jahren, leer = unbekannt */
    ageRating: integer("age_rating"),
    /** Woher sie stammt. "manual" setzt der Admin, das überschreibt keine Quelle. */
    ageRatingSource: text("age_rating_source", { enum: ageRatingSources }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("media_title_type_language_idx").on(table.title, table.type, table.language)],
);

/** Bibliotheken, die ein Nutzer sieht. Gilt nur ohne users.all_libraries. */
export const userLibraries = sqliteTable(
  "user_libraries",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    libraryId: integer("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.libraryId] })],
);

/** Einzelne Titel, die ein Nutzer immer oder nie sieht. Geht vor Bibliothek und Altersfreigabe. */
export const userTitles = sqliteTable(
  "user_titles",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mediaId: integer("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    allowed: integer("allowed", { mode: "boolean" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.mediaId] }), index("user_titles_media_idx").on(table.mediaId)],
);

/** Titelbilder von Büchern, aus der Buchdatei. Serien und Filme zeigen Bilder aus Jellyfin oder von TMDB. */
export const mediaCovers = sqliteTable("media_covers", {
  mediaId: integer("media_id")
    .primaryKey()
    .references(() => media.id, { onDelete: "cascade" }),
  contentType: text("content_type").notNull(),
  /** Base64, damit es in SQLite und Postgres dasselbe ist */
  data: text("data").notNull(),
});

export const mediaUnits = sqliteTable(
  "media_units",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    mediaId: integer("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    /** Staffel, bei Filmen leer */
    season: integer("season"),
    /** Episodennummer, bei Büchern das Kapitel, bei Filmen leer */
    number: integer("number"),
    title: text("title"),
    /** z. B. "episode", "movie", "chapter" (siehe BOOK_UNIT) */
    type: text("type").notNull(),
    /** Verknüpftes Video in Jellyfin (Item-ID), z. B. für Szenen zu einer Vokabel */
    jellyfinItemId: text("jellyfin_item_id"),
    /** Jellyfin-Medienquelle (bei mehreren Versionen einer Folge) */
    jellyfinMediaSourceId: text("jellyfin_media_source_id"),
    /** Staffel in Jellyfin (für das Staffelbild) */
    jellyfinSeasonId: text("jellyfin_season_id"),
    /** TMDB: Standbild der Folge und Poster der Staffel */
    tmdbStillPath: text("tmdb_still_path"),
    tmdbSeasonPosterPath: text("tmdb_season_poster_path"),
    createdAt: createdAt(),
  },
  (table) => [
    index("media_units_jellyfin_item_idx").on(table.jellyfinItemId),
    index("media_units_media_id_idx").on(table.mediaId),
    uniqueIndex("media_units_media_season_number_idx").on(
      table.mediaId,
      table.season,
      table.number,
    ),
  ],
);

/** Untertitelzeilen, bei Büchern die Sätze. Ein Buch hat keine Zeiten, dort steht in beiden Zeitspalten die Nummer des Satzes. */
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
    language: text("language", { enum: learningLanguages }).notNull().default(DEFAULT_LEARNING_LANGUAGE),
    baseForm: text("base_form").notNull(),
    pos: text("pos").notNull(),
    reading: text("reading"),
    /**
     * Übliche Schreibung laut Textanalyse, z. B. 居る zu いる. Damit findet das
     * Wörterbuch unter gleich klingenden Wörtern das richtige.
     */
    dictionaryForm: text("dictionary_form"),
    jmdictId: text("jmdict_id"),
    /**
     * Vom Admin entfernt (z. B. Lachen oder Musikzeichen). Die Zeile bleibt
     * stehen, sonst käme das Wort mit dem nächsten Import wieder.
     */
    removed: integer("removed", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("lemmas_language_base_form_pos_idx").on(table.language, table.baseForm, table.pos),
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
 * (z. B. ["polite","past"]), siehe lib/japanese/grammar.ts und lib/english/grammar.ts.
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

/**
 * Korrekturen von Hand für falsch erkannte Wörter, damit spätere Importe sie übernehmen (siehe vocabulary/corrections.ts).
 * Steht `fromLemmaId` so im Text, dass mit `before` Zeichen davor und `after` Zeichen danach `surface` herauskommt,
 * ist es in Wahrheit `toLemmaId`. Negative Zahlen nehmen Zeichen weg. Ein leeres `surface` gilt für jede Form.
 */
export const wordCorrections = sqliteTable(
  "word_corrections",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    fromLemmaId: integer("from_lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    toLemmaId: integer("to_lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    before: integer("before").notNull(),
    after: integer("after").notNull(),
    surface: text("surface").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("word_corrections_unique_idx").on(table.fromLemmaId, table.before, table.after, table.surface),
    index("word_corrections_to_lemma_idx").on(table.toLemmaId),
  ],
);

/** Was an einem gemeldeten Wort nicht stimmt */
export const reportReasons = ["word", "meaning", "reading", "other"] as const;
export type ReportReason = (typeof reportReasons)[number];

/** Von Nutzern auf der Lernkarte als falsch gemeldete Wörter. Erledigte werden gelöscht. */
export const wordReports = sqliteTable(
  "word_reports",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lemmaId: integer("lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    /** Satz auf der Karte und wo das Wort darin steht */
    subtitleId: integer("subtitle_id").references(() => subtitles.id, { onDelete: "set null" }),
    positionStart: integer("position_start"),
    reason: text("reason", { enum: reportReasons }).notNull(),
    note: text("note").notNull().default(""),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("word_reports_user_lemma_idx").on(table.userId, table.lemmaId),
    index("word_reports_lemma_idx").on(table.lemmaId),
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
    /** Zuletzt bewertet oder von Hand eingestuft. Leer bei Wörtern, die nur über "Study" dazukamen. */
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
    /** Fälligkeit im Vokabeltrainer (= card.dueAt), leer solange die Karte neu ist */
    nextReviewAt: integer("next_review_at", { mode: "timestamp" }),
    /** Zeitpunkt, an dem das Wort in den Trainer kam (Reihenfolge neuer Karten) */
    addedAt: integer("added_at", { mode: "timestamp_ms" }),
    /** FSRS-Karte (ts-fsrs) als JSON, leer solange noch nie gelernt */
    card: text("card", { mode: "json" }).$type<Record<string, unknown>>(),
    /** In der Prüfung gewusst (review/exam.ts). Mit „Again“ wieder leer, dann kommt das Wort noch einmal in eine Prüfung. */
    examPassedAt: integer("exam_passed_at", { mode: "timestamp" }),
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

/** Jede Bewertung im Vokabeltrainer, z. B. für Statistik und spätere FSRS-Optimierung. */
export const reviewLogs = sqliteTable(
  "review_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    progressId: integer("progress_id")
      .notNull()
      .references(() => learningProgress.id, { onDelete: "cascade" }),
    /** 1 = Nochmal, 2 = Schwer, 3 = Gut, 4 = Einfach */
    rating: integer("rating").notNull(),
    /** Zustand der Karte vor der Bewertung: 0 neu, 1 lernen, 2 wiederholen, 3 neu lernen */
    state: integer("state").notNull(),
    reviewedAt: integer("reviewed_at", { mode: "timestamp" }).notNull(),
    /** Vollständiges Revlog von ts-fsrs */
    log: text("log", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index("review_logs_user_reviewed_idx").on(table.userId, table.reviewedAt),
    index("review_logs_progress_idx").on(table.progressId),
  ],
);

/**
 * JLPT-Stufen (5 = N5 … 1 = N1) je JMdict-Eintrag, aus resources/jlpt.csv
 * beim Start geladen. Zuordnung zu Grundformen über die View lemma_jlpt.
 */
export const jlptWords = sqliteTable(
  "jlpt_words",
  {
    jmdictId: text("jmdict_id").primaryKey(),
    level: integer("level").notNull(),
    kanji: text("kanji").notNull().default(""),
    kana: text("kana").notNull(),
  },
  (table) => [index("jlpt_words_kanji_idx").on(table.kanji), index("jlpt_words_kana_idx").on(table.kana)],
);

/**
 * CEFR-Stufen englischer Wörter (6 = A1 … 1 = C2, wie bei JLPT heißt mehr: leichter), aus resources/cefr.csv beim
 * Start geladen. Auch sie stehen in der View lemma_jlpt.
 */
export const cefrWords = sqliteTable(
  "cefr_words",
  {
    baseForm: text("base_form").notNull(),
    pos: text("pos").notNull(),
    level: integer("level").notNull(),
  },
  (table) => [primaryKey({ columns: [table.baseForm, table.pos] })],
);

export const studyKinds = ["series", "season", "episode"] as const;
export type StudyKind = (typeof studyKinds)[number];

/**
 * Was ein Nutzer lernen will: eine ganze Serie (oder einen Film), eine Staffel oder eine Folge. Alle Wörter
 * daraus kommen von selbst in den Trainer, auch die von später importierten Folgen.
 */
export const studies = sqliteTable(
  "studies",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<StudyKind>().notNull(),
    mediaId: integer("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    /** Nur bei kind "season", null = Folgen ohne Staffel */
    season: integer("season"),
    /** Nur bei kind "episode" */
    mediaUnitId: integer("media_unit_id").references(() => mediaUnits.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("studies_user_idx").on(table.userId), index("studies_media_idx").on(table.mediaId)],
);

/** Persönliche API-Token zum Abfragen der eigenen Zahlen, siehe users/api-token.ts. Ohne Zeile ist der Zugriff aus. */
export const apiTokens = sqliteTable("api_tokens", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** SHA-256 des Tokens. Das Token selbst sieht der Nutzer nur beim Erzeugen. */
  tokenHash: text("token_hash").notNull().unique(),
  /** Zeitzone des Browsers beim Erzeugen, z. B. "Europe/Berlin". Sie bestimmt, wann der Lerntag beginnt. */
  timeZone: text("time_zone").notNull(),
  createdAt: createdAt(),
});

/** Geräte (Browser), die ein Nutzer für Benachrichtigungen eingerichtet hat, siehe reminders/. */
export const pushDevices = sqliteTable(
  "push_devices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Adresse beim Push-Dienst des Browsers, eindeutig je Gerät */
    endpoint: text("endpoint").notNull().unique(),
    /** Schlüssel des Browsers, mit denen die Nachricht verschlüsselt wird */
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** Welche Benachrichtigungen kommen und wann */
    settings: text("settings", { mode: "json" }).$type<ReminderSettings>().notNull(),
    /** Was davon schon verschickt ist */
    state: text("state", { mode: "json" }).$type<ReminderState>().notNull(),
    /** z. B. "Europe/Berlin" */
    timeZone: text("time_zone").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("push_devices_user_idx").on(table.userId)],
);

/** Eigene Vokabelliste eines Nutzers, von Hand angelegt oder aus einer Datei importiert (siehe lists/). */
export const vocabularyLists = sqliteTable(
  "vocabulary_lists",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    language: text("language", { enum: learningLanguages }).notNull().default(DEFAULT_LEARNING_LANGUAGE),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Wer die Liste erstellt hat, frei eingetragen. Steht auch in der exportierten Datei. */
    author: text("author").notNull().default(""),
    createdAt: createdAt(),
  },
  (table) => [index("vocabulary_lists_user_idx").on(table.userId)],
);

/**
 * Wörter einer Liste. Lesung und Bedeutungen stehen hier nur, wenn sie von denen des Wortes abweichen: Die gelten
 * für alle Nutzer, eine Liste darf sie nicht ändern.
 */
export const vocabularyListWords = sqliteTable(
  "vocabulary_list_words",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    listId: integer("list_id")
      .notNull()
      .references(() => vocabularyLists.id, { onDelete: "cascade" }),
    lemmaId: integer("lemma_id")
      .notNull()
      .references(() => lemmas.id, { onDelete: "cascade" }),
    /** Reihenfolge in der Liste */
    position: integer("position").notNull(),
    reading: text("reading"),
    meanings: text("meanings", { mode: "json" }).$type<string[]>(),
    note: text("note").notNull().default(""),
    /** Aus welcher Folge das Wort stammt. Als Text, denn beim Empfänger gibt es sie vielleicht nicht. */
    sourceTitle: text("source_title"),
    sourceSeason: integer("source_season"),
    sourceEpisode: integer("source_episode"),
  },
  (table) => [
    uniqueIndex("vocabulary_list_words_list_lemma_idx").on(table.listId, table.lemmaId),
    index("vocabulary_list_words_lemma_idx").on(table.lemmaId),
  ],
);
