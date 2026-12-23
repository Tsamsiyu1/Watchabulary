CREATE TABLE "media_covers" (
	"media_id" integer PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"data" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "author" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "bookorbit_id" integer;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "cover_version" text;--> statement-breakpoint
ALTER TABLE "media_covers" ADD CONSTRAINT "media_covers_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;
