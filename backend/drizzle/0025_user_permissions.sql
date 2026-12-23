ALTER TABLE `users` ADD `watch_videos` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `export_media` integer DEFAULT true NOT NULL;--> statement-breakpoint
-- Bisher gab es dafür einen Schalter für alle. Wer schauen durfte, darf es weiter, auch neue Konten.
UPDATE `users` SET `watch_videos` = true WHERE EXISTS (SELECT 1 FROM `server_settings` WHERE `key` = 'watchForEveryone' AND `value` = 'true');--> statement-breakpoint
INSERT INTO `server_settings` (`key`, `value`)
SELECT 'defaultAccess', '{"libraries":null,"maxAge":null,"allowUnrated":false,"titles":[]}' FROM `server_settings`
WHERE `key` = 'watchForEveryone' AND `value` = 'true'
  AND NOT EXISTS (SELECT 1 FROM `server_settings` WHERE `key` = 'defaultAccess');--> statement-breakpoint
UPDATE `server_settings` SET `value` = json_set(`value`,
  '$.watchVideos', json(CASE WHEN EXISTS (SELECT 1 FROM `server_settings` WHERE `key` = 'watchForEveryone' AND `value` = 'true') THEN 'true' ELSE 'false' END),
  '$.exportMedia', json('true'))
WHERE `key` = 'defaultAccess';--> statement-breakpoint
DELETE FROM `server_settings` WHERE `key` = 'watchForEveryone';
