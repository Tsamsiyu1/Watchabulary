CREATE TABLE `line_translations` (
	`subtitle_id` integer NOT NULL,
	`surface` text NOT NULL,
	`language` text NOT NULL,
	`translation` text NOT NULL,
	PRIMARY KEY(`subtitle_id`, `surface`, `language`),
	FOREIGN KEY (`subtitle_id`) REFERENCES `subtitles`(`id`) ON UPDATE no action ON DELETE cascade
);
