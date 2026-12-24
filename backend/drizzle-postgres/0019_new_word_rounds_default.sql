ALTER TABLE "users" ALTER COLUMN "new_word_rounds" SET DEFAULT true;--> statement-breakpoint
UPDATE "users" SET "new_word_rounds" = true;
