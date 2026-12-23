CREATE TABLE `user_libraries` (
	`user_id` integer NOT NULL,
	`type` text NOT NULL,
	PRIMARY KEY(`user_id`, `type`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `user_titles` (
	`user_id` integer NOT NULL,
	`media_id` integer NOT NULL,
	`allowed` integer NOT NULL,
	PRIMARY KEY(`user_id`, `media_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `user_titles_media_idx` ON `user_titles` (`media_id`);--> statement-breakpoint
ALTER TABLE `media` ADD `age_rating` integer;--> statement-breakpoint
ALTER TABLE `media` ADD `age_rating_source` text;--> statement-breakpoint
ALTER TABLE `users` ADD `last_login_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `last_login_method` text;--> statement-breakpoint
ALTER TABLE `users` ADD `all_libraries` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `max_age` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `allow_unrated` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `users` SET `last_login_at` = (SELECT max(`created_at`) FROM `sessions` WHERE `sessions`.`user_id` = `users`.`id`);
