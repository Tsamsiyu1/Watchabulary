CREATE TABLE `review_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`progress_id` integer NOT NULL,
	`rating` integer NOT NULL,
	`state` integer NOT NULL,
	`reviewed_at` integer NOT NULL,
	`log` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`progress_id`) REFERENCES `learning_progress`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `review_logs_user_reviewed_idx` ON `review_logs` (`user_id`,`reviewed_at`);--> statement-breakpoint
CREATE INDEX `review_logs_progress_idx` ON `review_logs` (`progress_id`);--> statement-breakpoint
ALTER TABLE `learning_progress` ADD `added_at` integer;--> statement-breakpoint
ALTER TABLE `learning_progress` ADD `card` text;--> statement-breakpoint
ALTER TABLE `users` ADD `new_cards_per_day` integer DEFAULT 20 NOT NULL;--> statement-breakpoint
-- Bisher als "lernen" markierte Wörter kommen in den Trainer, in der Reihenfolge der Markierung
UPDATE `learning_progress` SET `added_at` = COALESCE(`last_seen_at`, 0) * 1000 WHERE `status` = 'learning';
