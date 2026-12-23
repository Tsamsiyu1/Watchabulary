import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { learningProgress, media, mediaUnits, reviewLogs, studies, users, vocabularyLists, wordForms } from "../db/schema.js";
import { chunks, insertLemma, selectLemmas } from "../import/import-subtitles.js";
import { learningLanguages, type LearningLanguage } from "../languages.js";
import type { TextAnalyzer } from "../lib/analyzer.js";
import type { DictionaryEntry } from "../lib/japanese/dictionary.js";
import type { ToolsFor } from "../lib/language-tools.js";
import { prepareWords } from "../lists/lists.js";
import { listStudies, startStudy, studyingMedia, studyingSeason, studyingUnit, type StudyTarget } from "../study/studies.js";
import { isAllowed } from "../users/access.js";
import { getNativeLanguage } from "../users/settings.js";
import { applyCorrections } from "./corrections.js";
import type { Backup, BackupLemma, BackupList, BackupStudy, BackupWord } from "./format.js";

export interface RestoreOptions {
  toolsFor: ToolsFor;
  /** Bisherigen Lernstand verwerfen, statt je Wort den neueren Stand zu behalten */
  replace: boolean;
  /**
   * Wörter gelten für alle Nutzer. Fehlt eines auf dem Server, darf es nur ein Admin so anlegen, wie es in der Datei
   * steht. Bei allen anderen muss die eigene Textanalyse es bestätigen, und die Bedeutung kommt aus dem Wörterbuch.
   */
  trusted: boolean;
  /** Lernsprachen, die auf diesem Server aktiv sind. Ohne Angabe alle. */
  activeLanguages?: readonly LearningLanguage[];
}

export interface RestoreResult {
  /** Wörter, deren Stand aus dem Backup kommt */
  restored: number;
  /** Wörter, die seit dem Backup weitergelernt wurden und deshalb bleiben, wie sie sind */
  kept: number;
  /** Wörter, die dieser Server nicht kennt */
  skipped: number;
  /** Übernommene Bewertungen */
  reviews: number;
  /** Titel, die gelernt wurden, aber hier (noch) nicht importiert sind */
  missingMedia: string[];
  /** Vokabellisten, die neu sind oder Wörter dazubekommen haben */
  lists: number;
}

const lemmaKey = (word: { language: string; baseForm: string; pos: string }) => `${word.language}\u0000${word.pos}\u0000${word.baseForm}`;
/** Die Grundformen auf diesem Server, je Sprache gesucht */
async function findLemmas(db: Db, words: { language: LearningLanguage; baseForm: string; pos: string }[]) {
  const found: { id: number; language: string; baseForm: string; pos: string }[] = [];
  for (const language of learningLanguages) {
    for (const lemma of await selectLemmas(db, language, words.filter((word) => word.language === language))) found.push({ ...lemma, language });
  }
  return found;
}
const wordKey = (word: MissingWord) => `${lemmaKey(word)}\u0000${word.form?.surface ?? ""}`;
const toDate = (value: string | null) => (value ? new Date(value) : null);
/** Die Datenbank speichert Zeiten auf die Sekunde */
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** Stellt ein Backup für einen Nutzer wieder her. Geht etwas schief, bleibt alles, wie es war. */
export async function restoreBackup(db: Db, userId: number, backup: Backup, options: RestoreOptions): Promise<RestoreResult> {
  const { words, lists } = await applyCorrections(db, backup);
  const wanted = uniqueWords(words);
  // Wörter aus Listen legt sonst prepareWords an, mit der Bedeutung aus dem Wörterbuch
  const inLists = options.trusted ? lists.flatMap(({ language, words }) => words.map(({ lemma }) => ({ ...lemma, language, form: null }))) : [];
  const missing = await findMissing(db, [...wanted.values(), ...inLists], options);
  const writeLists = await prepareLists(db, userId, lists, options);

  return await db.transaction(async (tx) => {
    for (const { word, entry } of missing.lemmas) await insertLemma(tx, word, entry);
    if (options.replace) await tx.delete(vocabularyLists).where(eq(vocabularyLists.userId, userId)).run();
    // Vor den Formen: Ausdrücke wie 影分身の術 kennt die Textanalyse nicht, sie kommen erst mit der Liste
    const restoredLists = await writeLists(tx);
    const targets = await createForms(tx, wanted, missing.forms);

    // Wer noch nichts gelernt hat, übernimmt auch die Einstellungen, sonst wären z. B. Karten des anderen Lernmodus unsichtbar
    const isFresh = !(await tx
      .select({ id: learningProgress.id })
      .from(learningProgress)
      .where(and(eq(learningProgress.userId, userId), isNotNull(learningProgress.lastSeenAt)))
      .limit(1)
      .get());
    if (options.replace) {
      await tx.delete(learningProgress).where(eq(learningProgress.userId, userId)).run();
      await tx.delete(studies).where(eq(studies.userId, userId)).run();
    }
    if (options.replace || isFresh) {
      const { nativeLanguage, learningLanguage, ...settings } = backup.settings;
      // Eine hier abgeschaltete Lernsprache bleibt weg, dann gilt weiter die bisherige Auswahl
      const known = learningLanguage && (options.activeLanguages ?? learningLanguages).includes(learningLanguage);
      await tx.update(users).set({ ...settings, ...(known && { nativeLanguage, learningLanguage }) }).where(eq(users.id, userId)).run();
    }

    // Zuerst die Serien: Sie nehmen alle ihre Wörter neu auf, danach gilt für jedes der Stand aus dem Backup
    const missingMedia = await restoreStudies(tx, userId, backup.studies);
    const { restored, ids } = await restoreProgress(tx, userId, targets);
    return {
      restored,
      kept: targets.length - restored,
      skipped: wanted.size - targets.length,
      reviews: await restoreReviews(tx, userId, targets, ids),
      missingMedia,
      lists: restoredLists,
    };
  });
}

/** Jedes Wort einmal. Nach einer Korrektur können es zwei sein, dann gilt der neuere Stand mit allen Bewertungen. */
function uniqueWords(words: BackupWord[]): Map<string, BackupWord> {
  const unique = new Map<string, BackupWord>();
  for (const word of words) {
    const key = wordKey(word);
    const other = unique.get(key);
    const newer = other && (other.lastSeenAt ?? "") >= (word.lastSeenAt ?? "") ? other : word;
    unique.set(key, other ? { ...newer, reviews: [...other.reviews, ...word.reviews] } : word);
  }
  return unique;
}

/**
 * Analysiert die Wörter der Listen vor der Transaktion. Die zurückgegebene Funktion legt die Listen an. Gibt es eine
 * davon noch, bleibt sie, wie sie ist, und bekommt nur die Wörter dazu, die ihr fehlen.
 */
async function prepareLists(db: Db, userId: number, lists: BackupList[], { toolsFor }: RestoreOptions) {
  const native = await getNativeLanguage(db, userId);
  const prepared: { list: BackupList; write: Awaited<ReturnType<typeof prepareWords>> }[] = [];
  for (const list of lists) {
    const words = list.words.map(({ lemma, reading, meanings, note, source }) => ({
      word: lemma.baseForm,
      pos: lemma.pos,
      reading,
      meanings: meanings ?? undefined,
      note,
      source,
    }));
    prepared.push({ list, write: await prepareWords(db, await toolsFor(list.language), words, native) });
  }

  return async (tx: Db): Promise<number> => {
    const existing = await tx.select().from(vocabularyLists).where(eq(vocabularyLists.userId, userId)).all();
    let restored = 0;
    for (const { list, write } of prepared) {
      const createdAt = new Date(list.createdAt);
      const same = existing.filter(({ language }) => language === list.language);
      // Erstellt in derselben Sekunde heißt dieselbe Liste, auch wenn sie inzwischen anders heißt
      const current = same.find((other) => seconds(other.createdAt) === seconds(createdAt)) ?? same.find(({ name }) => name === list.name);
      // Jede nur einmal, sonst flössen zwei Listen aus dem Backup zusammen
      if (current) existing.splice(existing.indexOf(current), 1);
      const { language, name, description, author } = list;
      const id =
        current?.id ??
        (await tx.insert(vocabularyLists).values({ userId, language, name, description, author, createdAt }).returning({ id: vocabularyLists.id }).get()).id;
      const { added } = await write(tx, id);
      if (!current || added > 0) restored++;
    }
    return restored;
  };
}

type MissingWord = BackupLemma & Pick<BackupWord, "language" | "form">;
interface MissingLemma {
  word: Pick<BackupWord, "language" | "baseForm" | "pos" | "reading" | "dictionaryForm">;
  entry: (Pick<DictionaryEntry, "meanings"> & { jmdictId: string | null }) | null;
}
/** Grammatik der Formen, die angelegt werden dürfen, nach wordKey */
type FormGrammar = Map<string, string[]>;

/** Was der Server noch nicht kennt und angelegt werden darf. Schlägt vor der Transaktion im Wörterbuch nach. */
async function findMissing(db: Db, words: MissingWord[], { toolsFor, trusted }: RestoreOptions) {
  const known = new Set((await findLemmas(db, words)).map(lemmaKey));
  const missing = new Map<string, MissingLemma>();
  const forms: FormGrammar = new Map();

  for (const word of words) {
    const { tokenizer, dictionary } = await toolsFor(word.language);
    const analyzed = trusted ? null : analyze(tokenizer, word);
    if (!trusted && !analyzed) continue;
    if (word.form) forms.set(wordKey(word), analyzed?.grammar ?? word.form.grammar);

    const key = lemmaKey(word);
    if (known.has(key) || missing.has(key)) continue;
    const { reading, dictionaryForm } = analyzed ?? word;
    const own = trusted && word.meanings.length > 0;
    const entry = own ? word : ((await dictionary?.lookup(word.baseForm, word.pos, { reading, dictionaryForm })) ?? null);
    missing.set(key, {
      word: { language: word.language, baseForm: word.baseForm, pos: word.pos, dictionaryForm, reading: reading ?? (own ? null : (entry as DictionaryEntry | null)?.reading) ?? null },
      entry,
    });
  }
  return { lemmas: [...missing.values()], forms };
}

/** Das Wort, wie es ein Import anlegen würde. null, wenn die Textanalyse etwas anderes darin sieht. */
function analyze(tokenizer: TextAnalyzer, word: MissingWord) {
  const surface = word.form?.surface ?? word.baseForm;
  const { units } = tokenizer.tokenize(surface);
  const [unit] = units;
  return units.length === 1 && unit.surface === surface && unit.baseForm === word.baseForm && unit.pos === word.pos ? unit : null;
}

interface Target {
  word: BackupWord;
  kind: "form" | "lemma";
  id: number;
}

/** Ordnet die Wörter den IDs auf diesem Server zu und legt fehlende Formen an. */
async function createForms(tx: Db, wanted: Map<string, BackupWord>, allowed: FormGrammar): Promise<Target[]> {
  const lemmaIds = new Map((await findLemmas(tx, [...wanted.values()])).map((lemma) => [lemmaKey(lemma), lemma.id]));
  const values = [...wanted].flatMap(([key, { form, ...word }]) => {
    const lemmaId = lemmaIds.get(lemmaKey(word));
    const grammar = allowed.get(key);
    return form && lemmaId && grammar ? [{ lemmaId, surface: form.surface, grammar }] : [];
  });
  for (const batch of chunks(values)) await tx.insert(wordForms).values(batch).onConflictDoNothing().run();

  const formIds = new Map<string, number>();
  const lemmasWithForm = [...new Set([...wanted.values()].flatMap((word) => (word.form && lemmaIds.get(lemmaKey(word))) || []))];
  for (const batch of chunks(lemmasWithForm)) {
    for (const row of await tx
      .select({ id: wordForms.id, lemmaId: wordForms.lemmaId, surface: wordForms.surface })
      .from(wordForms)
      .where(inArray(wordForms.lemmaId, batch))
      .all()) {
      formIds.set(`${row.lemmaId}\u0000${row.surface}`, row.id);
    }
  }

  return [...wanted.values()].flatMap((word): Target[] => {
    const lemmaId = lemmaIds.get(lemmaKey(word));
    const id = word.form ? formIds.get(`${lemmaId}\u0000${word.form.surface}`) : lemmaId;
    return id ? [{ word, kind: word.form ? "form" : "lemma", id }] : [];
  });
}

/** Gibt die Titel zurück, die es hier nicht gibt oder die der Nutzer nicht sehen darf. */
async function restoreStudies(tx: Db, userId: number, wanted: BackupStudy[]): Promise<string[]> {
  const missing = new Set<string>();
  for (const study of wanted) {
    const target = await findStudied(tx, userId, study);
    if (!target) {
      missing.add(study.title);
      continue;
    }
    // Läuft es schon, bleiben auch die Wörter, die der Nutzer inzwischen herausgenommen hat, draußen
    const current = await listStudies(tx, userId);
    const running =
      study.kind === "series"
        ? studyingMedia(current, target.mediaId) === "all"
        : study.kind === "season"
          ? studyingSeason(current, target.mediaId, study.season)
          : studyingUnit(current, { id: target.unitId!, mediaId: target.mediaId, season: study.season });
    if (!running) await startStudy(tx, userId, target.study);
  }
  return [...missing];
}

async function findStudied(tx: Db, userId: number, study: BackupStudy): Promise<{ mediaId: number; unitId?: number; study: StudyTarget } | null> {
  const entry = await tx.select({ id: media.id }).from(media).where(and(eq(media.title, study.title), eq(media.type, study.type), eq(media.language, study.language), isAllowed(userId, media.id))).get();
  if (!entry) return null;
  if (study.kind === "series") return { mediaId: entry.id, study: { mediaId: entry.id } };
  if (study.kind === "season") return { mediaId: entry.id, study: { mediaId: entry.id, season: study.season } };
  const unit = await tx
    .select({ id: mediaUnits.id })
    .from(mediaUnits)
    .where(
      and(
        eq(mediaUnits.mediaId, entry.id),
        study.season === null ? isNull(mediaUnits.season) : eq(mediaUnits.season, study.season),
        study.number === null ? isNull(mediaUnits.number) : eq(mediaUnits.number, study.number),
      ),
    )
    .get();
  return unit ? { mediaId: entry.id, unitId: unit.id, study: { mediaUnitId: unit.id } } : null;
}

const targetKey = (kind: Target["kind"], id: number) => `${kind}:${id}`;

async function loadProgress(tx: Db, userId: number) {
  const rows = await tx
    .select({ id: learningProgress.id, formId: learningProgress.formId, lemmaId: learningProgress.lemmaId, lastSeenAt: learningProgress.lastSeenAt })
    .from(learningProgress)
    .where(eq(learningProgress.userId, userId))
    .all();
  return new Map(rows.map((row) => [row.formId != null ? targetKey("form", row.formId) : targetKey("lemma", row.lemmaId!), row]));
}

/** Übernimmt je Wort den neueren Stand. `ids` sind danach alle Einträge des Nutzers. */
async function restoreProgress(tx: Db, userId: number, targets: Target[]) {
  const existing = await loadProgress(tx, userId);
  const added: (typeof learningProgress.$inferInsert)[] = [];
  let restored = 0;
  for (const { word, kind, id } of targets) {
    const lastSeenAt = toDate(word.lastSeenAt);
    const values = {
      status: word.status,
      correctCount: word.correctCount,
      wrongCount: word.wrongCount,
      lastSeenAt,
      addedAt: toDate(word.addedAt),
      card: word.card,
      examPassedAt: toDate(word.examPassedAt ?? null),
      nextReviewAt: word.card && new Date(word.card.dueAt),
    };
    const current = existing.get(targetKey(kind, id));
    if (!current) added.push({ userId, formId: kind === "form" ? id : null, lemmaId: kind === "lemma" ? id : null, ...values });
    else if (!current.lastSeenAt || (lastSeenAt && seconds(lastSeenAt) >= seconds(current.lastSeenAt))) {
      await tx.update(learningProgress).set(values).where(eq(learningProgress.id, current.id)).run();
    } else continue;
    restored++;
  }
  for (const batch of chunks(added)) await tx.insert(learningProgress).values(batch).run();
  return { restored, ids: await loadProgress(tx, userId) };
}

/** Ergänzt fehlende Bewertungen, auch bei Wörtern, die seitdem weitergelernt wurden. */
async function restoreReviews(tx: Db, userId: number, targets: Target[], ids: Awaited<ReturnType<typeof loadProgress>>): Promise<number> {
  const reviewKey = (progressId: number, at: Date, rating: number) => `${progressId}:${seconds(at)}:${rating}`;
  const seen = new Set(
    (await tx
      .select({ progressId: reviewLogs.progressId, at: reviewLogs.reviewedAt, rating: reviewLogs.rating })
      .from(reviewLogs)
      .where(eq(reviewLogs.userId, userId))
      .all())
      .map((row) => reviewKey(row.progressId, row.at, row.rating)),
  );
  const added = targets.flatMap(({ word, kind, id }) => {
    const progressId = ids.get(targetKey(kind, id))!.id;
    return word.reviews
      .map((review) => ({ ...review, userId, progressId, reviewedAt: new Date(review.reviewedAt) }))
      .filter((review) => !seen.has(reviewKey(progressId, review.reviewedAt, review.rating)));
  });
  added.sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime());
  for (const batch of chunks(added)) await tx.insert(reviewLogs).values(batch).run();
  return added.length;
}
