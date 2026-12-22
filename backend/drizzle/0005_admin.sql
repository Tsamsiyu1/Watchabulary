ALTER TABLE `users` ADD `is_admin` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Bestehende Installationen: das älteste Konto mit Anmeldeweg wird Administrator.
UPDATE `users` SET `is_admin` = 1 WHERE `id` = (SELECT min(`user_id`) FROM `accounts`);
