import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { and, eq } from "drizzle-orm";

import { db } from "./db/index.js";
import {
  media,
  mediaUnits,
  subtitles,
  vocabulary,
  vocabularyOccurrences,
} from "./db/schema.js";
import { parseSrt } from "./srt.js";
import { initTokenizer, tokenize, closeTokenizer } from "./tokenize.js";
import { cleanSubtitleText } from "./subtitle-text.js";

const projectRoot = resolve(
  fileURLToPath(new URL("../../", import.meta.url)),
);

const srtPath = resolve(projectRoot, "test.srt");

const srt = await readFile(srtPath, "utf8");
const parsedSubtitles = parseSrt(srt);

console.log(`Gefundene Untertitel: ${parsedSubtitles.length}`);

const [mediaEntry] = await db
  .insert(media)
  .values({
    title: "Test",
    type: "anime",
    language: "ja",
  })
  .returning();

const [mediaUnit] = await db
  .insert(mediaUnits)
  .values({
    mediaId: mediaEntry.id,
    number: 1,
    title: "Test",
    type: "episode",
  })
  .returning();

const insertedSubtitles = await db
  .insert(subtitles)
  .values(
    parsedSubtitles.map((subtitle) => ({
      mediaUnitId: mediaUnit.id,
      number: subtitle.number,
      startTime: subtitle.startTime,
      endTime: subtitle.endTime,
      text: cleanSubtitleText(subtitle.text),
    })),
  )
  .returning();

console.log(
  `${insertedSubtitles.length} Untertitel in die Datenbank geschrieben.`,
);

await initTokenizer();

for (const subtitle of insertedSubtitles) {
  const units = tokenize(subtitle.text);

  for (const unit of units) {
    if (unit.pos === "OTHER") {
      continue;
    }

    const positionStart = unit.tokens[0].start;
    const positionEnd =
      unit.tokens[unit.tokens.length - 1].end;

    const [vocabularyEntry] = await db
      .insert(vocabulary)
      .values({
        surface: unit.surface,
        baseForm: unit.baseForm,
        reading: null,
        pos: unit.pos,
      })
      .onConflictDoNothing()
      .returning();

    let vocabularyId = vocabularyEntry?.id;

    if (!vocabularyId) {
      const [existing] = await db
        .select()
        .from(vocabulary)
        .where(
          and(
            eq(vocabulary.surface, unit.surface),
            eq(vocabulary.baseForm, unit.baseForm),
            eq(vocabulary.pos, unit.pos),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new Error(
          `Vocabulary konnte nicht gefunden werden: ${unit.surface}`,
        );
      }

      vocabularyId = existing.id;
    }

    await db.insert(vocabularyOccurrences).values({
      vocabularyId,
      subtitleId: subtitle.id,
      positionStart,
      positionEnd,
    });
  }
}




const testText = "いいかげんにしてくれませんか？";

console.log("\n--- Tokenizer-Test ---");

const testUnits = tokenize(testText);

for (const unit of testUnits) {
  console.log(
    `${unit.surface} → ${unit.baseForm} [${unit.pos}]`,
  );

  console.log(
    "  Tokens:",
    unit.tokens.map((token) => token.surface).join(" + "),
  );
}

closeTokenizer();

console.log("Vocabulary und Occurrences importiert.");