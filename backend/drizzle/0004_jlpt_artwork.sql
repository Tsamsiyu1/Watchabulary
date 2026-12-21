CREATE TABLE `jlpt_words` (
	`jmdict_id` text PRIMARY KEY NOT NULL,
	`level` integer NOT NULL,
	`kanji` text DEFAULT '' NOT NULL,
	`kana` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jlpt_words_kanji_idx` ON `jlpt_words` (`kanji`);--> statement-breakpoint
CREATE INDEX `jlpt_words_kana_idx` ON `jlpt_words` (`kana`);--> statement-breakpoint
ALTER TABLE `media` ADD `jellyfin_item_id` text;--> statement-breakpoint
ALTER TABLE `media` ADD `tmdb_type` text;--> statement-breakpoint
ALTER TABLE `media` ADD `tmdb_id` integer;--> statement-breakpoint
ALTER TABLE `media` ADD `tmdb_poster_path` text;--> statement-breakpoint
ALTER TABLE `media_units` ADD `jellyfin_season_id` text;--> statement-breakpoint
ALTER TABLE `media_units` ADD `tmdb_still_path` text;--> statement-breakpoint
ALTER TABLE `media_units` ADD `tmdb_season_poster_path` text;--> statement-breakpoint
-- JLPT-Stufe je Grundform: über die JMdict-ID, ohne Wörterbuch über die Schreibweise.
-- Bei mehreren Treffern gilt die leichtere Stufe (höhere Zahl).
CREATE VIEW `lemma_jlpt` AS
SELECT `l`.`id` AS `lemma_id`,
  COALESCE(
    -- 1. exakt über die JMdict-ID
    (SELECT `j`.`level` FROM `jlpt_words` `j` WHERE `j`.`jmdict_id` = `l`.`jmdict_id`),
    -- 2. ohne Wörterbucheintrag: über die Schreibung
    (SELECT MAX(`j`.`level`) FROM `jlpt_words` `j`
      WHERE `l`.`jmdict_id` IS NULL
        AND (`j`.`kanji` = `l`.`base_form` OR (`j`.`kanji` = '' AND `j`.`kana` = `l`.`base_form`))),
    -- 3. Eintrag nicht auf der Liste (z. B. andere JMdict-Fassung): Schreibung und Lesung müssen passen
    (SELECT MAX(`j`.`level`) FROM `jlpt_words` `j`
      WHERE `l`.`jmdict_id` IS NOT NULL AND `l`.`reading` IS NOT NULL
        AND `j`.`kana` = `l`.`reading`
        AND (`j`.`kanji` = `l`.`base_form` OR (`j`.`kanji` = '' AND `j`.`kana` = `l`.`base_form`)))
  ) AS `level`
FROM `lemmas` `l`;
