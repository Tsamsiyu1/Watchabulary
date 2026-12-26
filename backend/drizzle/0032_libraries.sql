CREATE TABLE `libraries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text,
	`type` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `libraries_type_unique` ON `libraries` (`type`);--> statement-breakpoint
ALTER TABLE `media` ADD `library_id` integer REFERENCES libraries(id);--> statement-breakpoint
-- Bisher war jede Art von Titeln eine Bibliothek. So bleibt es, bis der Admin etwas verschiebt.
INSERT INTO `libraries` (`type`, `created_at`) VALUES ('anime', unixepoch()), ('series', unixepoch()), ('movie', unixepoch()), ('book', unixepoch());--> statement-breakpoint
INSERT INTO `libraries` (`type`, `created_at`)
SELECT `type`, unixepoch() FROM (SELECT `type` FROM `media` UNION SELECT `type` FROM `user_libraries`) AS `used`
WHERE `type` NOT IN ('anime', 'series', 'movie', 'book') ORDER BY `type`;--> statement-breakpoint
UPDATE `media` SET `library_id` = (SELECT `libraries`.`id` FROM `libraries` WHERE `libraries`.`type` = `media`.`type`);--> statement-breakpoint
CREATE TABLE `__new_user_libraries` (
	`user_id` integer NOT NULL,
	`library_id` integer NOT NULL,
	PRIMARY KEY(`user_id`, `library_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_user_libraries` (`user_id`, `library_id`)
SELECT `user_libraries`.`user_id`, `libraries`.`id` FROM `user_libraries` JOIN `libraries` ON `libraries`.`type` = `user_libraries`.`type`;--> statement-breakpoint
DROP TABLE `user_libraries`;--> statement-breakpoint
ALTER TABLE `__new_user_libraries` RENAME TO `user_libraries`;--> statement-breakpoint
-- Zugriff neuer Konten: bisher Arten, jetzt IDs
UPDATE `server_settings` SET `value` = json_set(`value`, '$.libraries', json((
  SELECT json_group_array(`libraries`.`id`) FROM `libraries`
  WHERE `libraries`.`type` IN (SELECT `chosen`.`value` FROM json_each(`server_settings`.`value`, '$.libraries') AS `chosen`)
)))
WHERE `key` = 'defaultAccess' AND json_type(`value`, '$.libraries') = 'array';
