CREATE TABLE `kanji` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`character` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kanji_character_unique` ON `kanji` (`character`);--> statement-breakpoint
CREATE TABLE `learning_progress` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`lemma_id` integer,
	`form_id` integer,
	`status` text DEFAULT 'new' NOT NULL,
	`correct_count` integer DEFAULT 0 NOT NULL,
	`wrong_count` integer DEFAULT 0 NOT NULL,
	`last_seen_at` integer,
	`next_review_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`form_id`) REFERENCES `word_forms`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "learning_progress_one_target" CHECK(("learning_progress"."lemma_id" IS NULL) <> ("learning_progress"."form_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `learning_progress_user_lemma_idx` ON `learning_progress` (`user_id`,`lemma_id`) WHERE "learning_progress"."lemma_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `learning_progress_user_form_idx` ON `learning_progress` (`user_id`,`form_id`) WHERE "learning_progress"."form_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `learning_progress_next_review_idx` ON `learning_progress` (`user_id`,`next_review_at`);--> statement-breakpoint
CREATE TABLE `lemma_kanji` (
	`lemma_id` integer NOT NULL,
	`kanji_id` integer NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`kanji_id`) REFERENCES `kanji`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lemma_kanji_unique_idx` ON `lemma_kanji` (`lemma_id`,`kanji_id`,`position`);--> statement-breakpoint
CREATE INDEX `lemma_kanji_kanji_id_idx` ON `lemma_kanji` (`kanji_id`);--> statement-breakpoint
CREATE TABLE `lemma_meanings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lemma_id` integer NOT NULL,
	`language` text NOT NULL,
	`meaning` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lemma_meanings_lemma_id_idx` ON `lemma_meanings` (`lemma_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `lemma_meanings_unique_idx` ON `lemma_meanings` (`lemma_id`,`language`,`meaning`);--> statement-breakpoint
CREATE TABLE `lemmas` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`base_form` text NOT NULL,
	`pos` text NOT NULL,
	`reading` text,
	`jmdict_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lemmas_base_form_pos_idx` ON `lemmas` (`base_form`,`pos`);--> statement-breakpoint
CREATE TABLE `media` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`type` text NOT NULL,
	`language` text DEFAULT 'ja' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_title_type_idx` ON `media` (`title`,`type`);--> statement-breakpoint
CREATE TABLE `media_units` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`media_id` integer NOT NULL,
	`season` integer,
	`number` integer,
	`title` text,
	`type` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `media_units_media_id_idx` ON `media_units` (`media_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `media_units_media_season_number_idx` ON `media_units` (`media_id`,`season`,`number`);--> statement-breakpoint
CREATE TABLE `occurrences` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`form_id` integer NOT NULL,
	`subtitle_id` integer NOT NULL,
	`position_start` integer NOT NULL,
	`position_end` integer NOT NULL,
	FOREIGN KEY (`form_id`) REFERENCES `word_forms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subtitle_id`) REFERENCES `subtitles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `occurrences_form_id_idx` ON `occurrences` (`form_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `occurrences_subtitle_position_idx` ON `occurrences` (`subtitle_id`,`position_start`);--> statement-breakpoint
CREATE TABLE `subtitles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`media_unit_id` integer NOT NULL,
	`number` integer NOT NULL,
	`start_time` integer NOT NULL,
	`end_time` integer NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`media_unit_id`) REFERENCES `media_units`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `subtitles_media_unit_id_idx` ON `subtitles` (`media_unit_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `subtitles_media_unit_number_idx` ON `subtitles` (`media_unit_id`,`number`);--> statement-breakpoint
CREATE INDEX `subtitles_media_unit_start_idx` ON `subtitles` (`media_unit_id`,`start_time`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`learning_mode` text DEFAULT 'form' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE TABLE `word_forms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lemma_id` integer NOT NULL,
	`surface` text NOT NULL,
	`grammar` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `word_forms_lemma_id_idx` ON `word_forms` (`lemma_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `word_forms_lemma_surface_idx` ON `word_forms` (`lemma_id`,`surface`);