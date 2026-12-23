CREATE TABLE "user_libraries" (
	"user_id" bigint NOT NULL,
	"type" text NOT NULL,
	PRIMARY KEY ("user_id", "type")
);
--> statement-breakpoint
CREATE TABLE "user_titles" (
	"user_id" bigint NOT NULL,
	"media_id" bigint NOT NULL,
	"allowed" boolean NOT NULL,
	PRIMARY KEY ("user_id", "media_id")
);
--> statement-breakpoint
ALTER TABLE "user_libraries" ADD CONSTRAINT "user_libraries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "user_titles" ADD CONSTRAINT "user_titles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "user_titles" ADD CONSTRAINT "user_titles_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "media"("id") ON DELETE cascade;--> statement-breakpoint
CREATE INDEX "user_titles_media_idx" ON "user_titles" ("media_id");--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "age_rating" bigint;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "age_rating_source" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_login_at" bigint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_login_method" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "all_libraries" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "max_age" bigint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "allow_unrated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "users" SET "last_login_at" = (SELECT max("created_at") FROM "sessions" WHERE "sessions"."user_id" = "users"."id");
