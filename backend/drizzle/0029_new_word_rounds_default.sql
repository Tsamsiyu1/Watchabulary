-- SQLite kann den Standardwert einer Spalte nicht ändern. Bisher war er aus, neu angelegt gilt er für alle Konten.
ALTER TABLE `users` DROP COLUMN `new_word_rounds`;--> statement-breakpoint
ALTER TABLE `users` ADD `new_word_rounds` integer DEFAULT true NOT NULL;
