CREATE TABLE `word_corrections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_lemma_id` integer NOT NULL,
	`to_lemma_id` integer NOT NULL,
	`before` integer NOT NULL,
	`after` integer NOT NULL,
	`surface` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`from_lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `word_corrections_unique_idx` ON `word_corrections` (`from_lemma_id`,`before`,`after`,`surface`);--> statement-breakpoint
CREATE INDEX `word_corrections_to_lemma_idx` ON `word_corrections` (`to_lemma_id`);--> statement-breakpoint
CREATE TABLE `word_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`lemma_id` integer NOT NULL,
	`subtitle_id` integer,
	`position_start` integer,
	`reason` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lemma_id`) REFERENCES `lemmas`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subtitle_id`) REFERENCES `subtitles`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `word_reports_user_lemma_idx` ON `word_reports` (`user_id`,`lemma_id`);--> statement-breakpoint
CREATE INDEX `word_reports_lemma_idx` ON `word_reports` (`lemma_id`);