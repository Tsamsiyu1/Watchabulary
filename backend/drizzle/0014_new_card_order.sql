ALTER TABLE `users` ADD `new_card_order` text DEFAULT 'appearance' NOT NULL;--> statement-breakpoint
UPDATE `users` SET `new_card_order` = 'easy' WHERE `easy_first` = 1;
