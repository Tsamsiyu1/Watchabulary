CREATE TABLE "cefr_words" (
	"base_form" text NOT NULL,
	"pos" text NOT NULL,
	"level" bigint NOT NULL,
	PRIMARY KEY ("base_form", "pos")
);
--> statement-breakpoint
ALTER TABLE "lemmas" ADD COLUMN "language" text DEFAULT 'ja' NOT NULL;--> statement-breakpoint
DROP INDEX "lemmas_base_form_pos_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "lemmas_language_base_form_pos_idx" ON "lemmas" ("language", "base_form", "pos");--> statement-breakpoint
DROP INDEX "media_title_type_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "media_title_type_language_idx" ON "media" ("title", "type", "language");--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "native_language" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "learning_language" text;--> statement-breakpoint
ALTER TABLE "vocabulary_lists" ADD COLUMN "language" text DEFAULT 'ja' NOT NULL;--> statement-breakpoint
-- Wer schon da ist, lernt weiter Japanisch mit englischen Bedeutungen und wird nicht gefragt
UPDATE "users" SET "native_language" = 'en', "learning_language" = 'ja';--> statement-breakpoint
DROP VIEW "lemma_jlpt";--> statement-breakpoint
CREATE VIEW "lemma_jlpt" AS
SELECT l.id AS lemma_id,
  CASE WHEN l.language = 'en' THEN COALESCE(
    (SELECT c.level FROM cefr_words c WHERE c.base_form = l.base_form AND c.pos = l.pos),
    (SELECT MAX(c.level) FROM cefr_words c WHERE c.base_form = l.base_form)
  ) ELSE COALESCE(
    (SELECT j.level FROM jlpt_words j WHERE j.jmdict_id = l.jmdict_id),
    (SELECT MAX(j.level) FROM jlpt_words j
      WHERE l.jmdict_id IS NULL
        AND (j.kanji = l.base_form OR (j.kanji = '' AND j.kana = l.base_form))),
    (SELECT MAX(j.level) FROM jlpt_words j
      WHERE l.jmdict_id IS NOT NULL AND l.reading IS NOT NULL
        AND j.kana = l.reading
        AND (j.kanji = l.base_form OR (j.kanji = '' AND j.kana = l.base_form)))
  ) END AS level
FROM lemmas l;
