ALTER TABLE "users" ADD COLUMN "extra_new_cards" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "extra_new_cards_at" bigint;
