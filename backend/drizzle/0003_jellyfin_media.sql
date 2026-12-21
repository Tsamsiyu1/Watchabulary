ALTER TABLE `media_units` ADD `jellyfin_item_id` text;--> statement-breakpoint
ALTER TABLE `media_units` ADD `jellyfin_media_source_id` text;--> statement-breakpoint
CREATE INDEX `media_units_jellyfin_item_idx` ON `media_units` (`jellyfin_item_id`);