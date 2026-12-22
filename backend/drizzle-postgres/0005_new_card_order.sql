ALTER TABLE "users" ADD COLUMN "new_card_order" text DEFAULT 'appearance' NOT NULL;--> statement-breakpoint
UPDATE "users" SET "new_card_order" = 'easy' WHERE "easy_first";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "easy_first";
