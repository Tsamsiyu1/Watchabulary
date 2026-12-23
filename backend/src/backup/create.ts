import { asc, eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, lemmaMeanings, lemmas, media, mediaUnits, reviewLogs, studies, users, vocabularyLists, vocabularyListWords, wordForms } from "../db/schema.js";
import { DEFAULT_LEARNING_LANGUAGE } from "../languages.js";
import { BACKUP_FORMAT, BACKUP_VERSION, type Backup, type BackupLemma, type BackupList, type BackupWord } from "./format.js";

/** Lernstand, Verlauf, Einstellungen, gelernte Serien und Vokabellisten eines Nutzers. Untertitel und Konto gehören nicht dazu. */
export async function createBackup(db: Db, userId: number, now = new Date()): Promise<Backup> {
  // Eine Transaktion auch beim Lesen, damit alles vom selben Stand ist
  return await db.transaction(async (tx) => {
    const user = (await tx.select().from(users).where(eq(users.id, userId)).get())!;
    const rows = await tx
      .select({ progress: learningProgress, lemma: lemmas, form: wordForms })
      .from(learningProgress)
      .leftJoin(wordForms, eq(wordForms.id, learningProgress.formId))
      .innerJoin(lemmas, sql`${lemmas.id} = coalesce(${learningProgress.lemmaId}, ${wordForms.lemmaId})`)
      .where(eq(learningProgress.userId, userId))
      .orderBy(asc(learningProgress.id))
      .all();

    const reviews = new Map<number, BackupWord["reviews"]>();
    for (const row of await tx.select().from(reviewLogs).where(eq(reviewLogs.userId, userId)).orderBy(asc(reviewLogs.id)).all()) {
      const list = reviews.get(row.progressId) ?? [];
      list.push({ rating: row.rating, state: row.state, reviewedAt: row.reviewedAt.toISOString(), log: row.log });
      reviews.set(row.progressId, list);
    }

    const meanings = new Map<number, BackupWord["meanings"]>();
    for (const row of await tx.select().from(lemmaMeanings).orderBy(asc(lemmaMeanings.lemmaId), asc(lemmaMeanings.position)).all()) {
      const list = meanings.get(row.lemmaId) ?? [];
      list.push({ language: row.language, text: row.meaning });
      meanings.set(row.lemmaId, list);
    }

    const describe = (lemma: typeof lemmas.$inferSelect): BackupLemma => ({
      baseForm: lemma.baseForm,
      pos: lemma.pos,
      reading: lemma.reading,
      dictionaryForm: lemma.dictionaryForm,
      jmdictId: lemma.jmdictId,
      meanings: meanings.get(lemma.id) ?? [],
    });

    const listWords = new Map<number, BackupList["words"]>();
    for (const { entry, lemma } of await tx
      .select({ entry: vocabularyListWords, lemma: lemmas })
      .from(vocabularyListWords)
      .innerJoin(vocabularyLists, eq(vocabularyLists.id, vocabularyListWords.listId))
      .innerJoin(lemmas, eq(lemmas.id, vocabularyListWords.lemmaId))
      .where(eq(vocabularyLists.userId, userId))
      .orderBy(asc(vocabularyListWords.position))
      .all()) {
      const list = listWords.get(entry.listId) ?? [];
      list.push({
        lemma: describe(lemma),
        reading: entry.reading,
        meanings: entry.meanings,
        note: entry.note,
        source: entry.sourceTitle === null ? null : { title: entry.sourceTitle, season: entry.sourceSeason, episode: entry.sourceEpisode },
      });
      listWords.set(entry.listId, list);
    }
    const lists = await tx.select().from(vocabularyLists).where(eq(vocabularyLists.userId, userId)).orderBy(asc(vocabularyLists.id)).all();

    const studied = await tx
      .select({ language: media.language, title: media.title, type: media.type, kind: studies.kind, season: studies.season, unitSeason: mediaUnits.season, number: mediaUnits.number })
      .from(studies)
      .innerJoin(media, eq(media.id, studies.mediaId))
      .leftJoin(mediaUnits, eq(mediaUnits.id, studies.mediaUnitId))
      .where(eq(studies.userId, userId))
      .orderBy(asc(studies.id))
      .all();

    // Die kleinste Version, die alles darin kennt, damit es möglichst auch ältere Server lesen
    const watches = user.examTasks?.some((type) => type === "watchWord" || type === "watchSentence");
    const listens = user.examTasks?.some((type) => type === "listenWord" || type === "listenSentence");
    const otherLanguages = rows.some(({ lemma }) => lemma.language !== DEFAULT_LEARNING_LANGUAGE) || studied.some((study) => study.language !== DEFAULT_LEARNING_LANGUAGE);
    return {
      format: BACKUP_FORMAT,
      version: watches ? BACKUP_VERSION : listens ? 3 : otherLanguages ? 2 : 1,
      createdAt: now.toISOString(),
      settings: {
        learningMode: user.learningMode,
        newCardsPerDay: user.newCardsPerDay,
        newCardOrder: user.newCardOrder,
        largePlayer: user.largePlayer,
        nativeLanguage: user.nativeLanguage ?? undefined,
        learningLanguage: user.learningLanguage ?? undefined,
        theme: user.theme,
        themeColors: user.themeColors ?? undefined,
        progressPositions: user.progressPositions,
        examTasks: user.examTasks ?? undefined,
        newWordRounds: user.newWordRounds,
      },
      studies: studied.map(({ unitSeason, ...study }) => ({ ...study, season: study.kind === "episode" ? unitSeason : study.season })),
      words: rows
        // Vom JLPT-Modus nur vorgemerkt, siehe study/jlpt-cards.ts
        .filter(({ progress }) => progress.status !== "new" || progress.lastSeenAt)
        .map(({ progress, lemma, form }) => ({
          language: lemma.language,
          ...describe(lemma),
          form: form && { surface: form.surface, grammar: form.grammar },
          status: progress.status as BackupWord["status"],
          correctCount: progress.correctCount,
          wrongCount: progress.wrongCount,
          lastSeenAt: progress.lastSeenAt?.toISOString() ?? null,
          addedAt: progress.addedAt?.toISOString() ?? null,
          card: progress.card as BackupWord["card"],
          examPassedAt: progress.examPassedAt?.toISOString() ?? null,
          reviews: reviews.get(progress.id) ?? [],
        })),
      lists: lists.map(({ id, language, name, description, author, createdAt }) => ({
        language,
        name,
        description,
        author,
        createdAt: createdAt.toISOString(),
        words: listWords.get(id) ?? [],
      })),
    };
  });
}
