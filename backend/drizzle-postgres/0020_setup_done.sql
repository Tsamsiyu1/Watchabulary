ALTER TABLE "users" ADD COLUMN "setup_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Wer schon eine Sprache gewählt hat, richtet sein Konto nicht noch einmal ein.
UPDATE "users" SET "setup_done" = true WHERE "native_language" IS NOT NULL;
