ALTER TABLE "users" ADD COLUMN "watch_videos" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "export_media" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Bisher gab es dafür einen Schalter für alle. Wer schauen durfte, darf es weiter, auch neue Konten.
UPDATE "users" SET "watch_videos" = true WHERE EXISTS (SELECT 1 FROM "server_settings" WHERE "key" = 'watchForEveryone' AND "value" = 'true'::jsonb);--> statement-breakpoint
INSERT INTO "server_settings" ("key", "value")
SELECT 'defaultAccess', '{"libraries":null,"maxAge":null,"allowUnrated":false,"titles":[]}'::jsonb FROM "server_settings"
WHERE "key" = 'watchForEveryone' AND "value" = 'true'::jsonb
  AND NOT EXISTS (SELECT 1 FROM "server_settings" WHERE "key" = 'defaultAccess');--> statement-breakpoint
UPDATE "server_settings" SET "value" = "value" || jsonb_build_object(
  'watchVideos', EXISTS (SELECT 1 FROM "server_settings" WHERE "key" = 'watchForEveryone' AND "value" = 'true'::jsonb),
  'exportMedia', true)
WHERE "key" = 'defaultAccess';--> statement-breakpoint
DELETE FROM "server_settings" WHERE "key" = 'watchForEveryone';
