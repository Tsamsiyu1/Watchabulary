CREATE TABLE `kanji` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`character` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `kanji_character_unique` ON `kanji` (`character`);--> statement-breakpoint
CREATE TABLE `learning_progress` (
	`user_id` integer NOT NULL,
	`vocabulary_id` integer NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`correct_count` integer DEFAULT 0 NOT NULL,
	`wrong_count` integer DEFAULT 0 NOT NULL,
	`last_seen_at` integer,
	`next_review_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`vocabulary_id`) REFERENCES `vocabulary`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `learning_progress_user_vocabulary_idx` ON `learning_progress` (`user_id`,`vocabulary_id`);--> statement-breakpoint
CREATE INDEX `learning_progress_user_id_idx` ON `learning_progress` (`user_id`);--> statement-breakpoint
CREATE INDEX `learning_progress_next_review_idx` ON `learning_progress` (`user_id`,`next_review_at`);--> statement-breakpoint
CREATE TABLE `media` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`title` text NOT NULL,
	`type` text NOT NULL,
	`language` text DEFAULT 'ja' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `media_units` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`media_id` integer NOT NULL,
	`number` integer,
	`title` text,
	`type` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `media_units_media_id_idx` ON `media_units` (`media_id`);--> statement-breakpoint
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
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE TABLE `vocabulary` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`surface` text NOT NULL,
	`base_form` text NOT NULL,
	`reading` text,
	`pos` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vocabulary_surface_base_pos_idx` ON `vocabulary` (`surface`,`base_form`,`pos`);--> statement-breakpoint
CREATE TABLE `vocabulary_kanji` (
	`vocabulary_id` integer NOT NULL,
	`kanji_id` integer NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`vocabulary_id`) REFERENCES `vocabulary`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`kanji_id`) REFERENCES `kanji`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vocabulary_kanji_unique_idx` ON `vocabulary_kanji` (`vocabulary_id`,`kanji_id`,`position`);--> statement-breakpoint
CREATE INDEX `vocabulary_kanji_vocabulary_id_idx` ON `vocabulary_kanji` (`vocabulary_id`);--> statement-breakpoint
CREATE INDEX `vocabulary_kanji_kanji_id_idx` ON `vocabulary_kanji` (`kanji_id`);--> statement-breakpoint
CREATE TABLE `vocabulary_meanings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vocabulary_id` integer NOT NULL,
	`language` text NOT NULL,
	`meaning` text NOT NULL,
	FOREIGN KEY (`vocabulary_id`) REFERENCES `vocabulary`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vocabulary_meanings_vocabulary_id_idx` ON `vocabulary_meanings` (`vocabulary_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `vocabulary_meanings_unique_idx` ON `vocabulary_meanings` (`vocabulary_id`,`language`,`meaning`);--> statement-breakpoint
CREATE TABLE `vocabulary_occurrences` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vocabulary_id` integer NOT NULL,
	`subtitle_id` integer NOT NULL,
	`position_start` integer NOT NULL,
	`position_end` integer NOT NULL,
	FOREIGN KEY (`vocabulary_id`) REFERENCES `vocabulary`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subtitle_id`) REFERENCES `subtitles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vocabulary_occurrences_vocabulary_id_idx` ON `vocabulary_occurrences` (`vocabulary_id`);--> statement-breakpoint
CREATE INDEX `vocabulary_occurrences_subtitle_id_idx` ON `vocabulary_occurrences` (`subtitle_id`);--> statement-breakpoint
CREATE INDEX `vocabulary_occurrences_position_idx` ON `vocabulary_occurrences` (`subtitle_id`,`position_start`);