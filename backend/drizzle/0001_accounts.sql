-- Von Hand geschrieben: drizzle-kit würde die Tabelle users neu aufbauen.
-- Das löscht in SQLite per ON DELETE CASCADE den Lernstand, deshalb nur ADD COLUMN.
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `display_name` text;--> statement-breakpoint
ALTER TABLE `users` ADD `jellyfin_user_id` text;--> statement-breakpoint
ALTER TABLE `users` ADD `jellyfin_token` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_jellyfin_user_id_idx` ON `users` (`jellyfin_user_id`);
