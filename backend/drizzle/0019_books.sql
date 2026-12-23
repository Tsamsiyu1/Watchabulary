CREATE TABLE `media_covers` (
	`media_id` integer PRIMARY KEY NOT NULL,
	`content_type` text NOT NULL,
	`data` text NOT NULL,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `media` ADD `author` text;--> statement-breakpoint
ALTER TABLE `media` ADD `bookorbit_id` integer;--> statement-breakpoint
ALTER TABLE `media` ADD `cover_version` text;