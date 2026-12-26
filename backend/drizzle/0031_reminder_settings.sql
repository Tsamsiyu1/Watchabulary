-- Bisher gab es nur die tägliche Erinnerung. Sie bleibt zu ihrer Uhrzeit, alles Neue ist aus, bis es jemand einschaltet.
ALTER TABLE `push_devices` ADD `settings` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `push_devices` ADD `state` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
UPDATE `push_devices` SET
	`settings` = '{"daily":{"on":true,"time":"' || `remind_at` || '"},"evening":{"on":false,"time":"20:30"},"threshold":{"on":false,"count":20},"episodes":{"on":false},"snooze":{"on":true,"minutes":60},"quiet":{"on":true,"from":"22:00","until":"08:00"}}',
	`state` = CASE WHEN `reminded_on` IS NULL THEN '{}' ELSE '{"dailyOn":"' || `reminded_on` || '"}' END;--> statement-breakpoint
ALTER TABLE `push_devices` DROP COLUMN `remind_at`;--> statement-breakpoint
ALTER TABLE `push_devices` DROP COLUMN `reminded_on`;
