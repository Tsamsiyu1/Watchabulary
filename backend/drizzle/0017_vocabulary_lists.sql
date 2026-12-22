CREATE TABLE `vocabulary_list_words` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`list_id` integer NOT NULL,
	`lemma_id` integer NOT NULL,
	`position` integer NOT NULL,
	`reading` text,
	`meanings` text,
	`note` text DEFAULT '' NOT NULL,
	`source_title` text,
	`source_season` integer,
	`source_episode` integer,
	FOREIGN KEY (`list_id`) REFERENCES `vocabulary_lists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vocabulary_list_words_list_lemma_idx` ON `vocabulary_list_words` (`list_id`,`lemma_id`);--> statement-breakpoint
CREATE INDEX `vocabulary_list_words_lemma_idx` ON `vocabulary_list_words` (`lemma_id`);--> statement-breakpoint
CREATE TABLE `vocabulary_lists` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`author` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vocabulary_lists_user_idx` ON `vocabulary_lists` (`user_id`);