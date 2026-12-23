import { and, eq, isNotNull, max, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, users } from "../db/schema.js";
import type { DictionaryService } from "../dictionary/service.js";
import { DEFAULT_NATIVE_LANGUAGE, MEANING_LANGUAGES, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { syncStudies } from "../study/studies.js";
import type { DeeplClient, DeeplUsage } from "../translation/deepl.js";
import { markedKey, type LineTranslator } from "../translation/line-translator.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { lemmaHasMeaning } from "./learnable.js";

/** So oft kommen fertige Wörter zwischendurch in die Lernstapel */
const SYNC_EVERY = 50;

export interface ProcessingStatus {
  running: { step: string; percent: number } | null;
  error: string | null;
  /** Ergebnis des letzten Durchgangs über alle Wörter seit dem Start des Servers */
  result: { language: LearningLanguage; found: number; left: number } | null;
  /** Was ein Durchgang höchstens übersetzen würde. Schon Übersetztes zählt nicht. `null`, solange einer läuft */
  estimate: { words: number; characters: number } | null;
  /** Kontingent von DeepL, `null` ohne DeepL oder wenn es nicht antwortet */
  usage: DeeplUsage | null;
}

export type WordProcessor = ReturnType<typeof createWordProcessor>;

/**
 * Sucht im Hintergrund Bedeutungen für Wörter, die im Wörterbuch fehlen: DeepL übersetzt das Wort und seinen Satz.
 * Meinen beide dasselbe, wird die Bedeutung gespeichert, sonst bleibt das Wort unter „Needs attention“.
 */
export function createWordProcessor(deps: { db: Db; translator: LineTranslator; readonly deepl: DeeplClient | null; dictionaryService?: DictionaryService }) {
  const { db, translator } = deps;
  let running: ProcessingStatus["running"] = null;
  let error: string | null = null;
  let result: ProcessingStatus["result"] = null;
  let work: Promise<void> = Promise.resolve();
  /** Laufende und wartende Arbeiten */
  let jobs = 0;
  let closed = false;

  /** Sprachen, in denen Bedeutungen gebraucht werden: die eigenen Sprachen aller, die diese Sprache lernen */
  async function targets(language: LearningLanguage): Promise<NativeLanguage[]> {
    const rows = await db
      .selectDistinct({ native: users.nativeLanguage })
      .from(users)
      .where(and(eq(users.learningLanguage, language), isNotNull(users.nativeLanguage)))
      .all();
    const natives = rows.length ? rows.map((row) => row.native!) : [DEFAULT_NATIVE_LANGUAGE];
    return [...new Set(natives.map((native) => translationLanguage(native, language)))].sort();
  }

  /** Wörter ohne Bedeutung mit ihrem ersten Satz, häufige zuerst. `after`: nur die mit höherer ID, also neue */
  const pending = (language: LearningLanguage, after = 0) =>
    db.rows<{ id: number; baseForm: string; subtitleId: number; text: string; start: number; end: number }>(sql`
      WITH used AS (
        SELECT wf.lemma_id AS id, count(*) AS n, min(o.id) AS example
        FROM occurrences o JOIN word_forms wf ON wf.id = o.form_id GROUP BY wf.lemma_id
      )
      SELECT l.id, l.base_form AS "baseForm", s.id AS "subtitleId", s.text, o.position_start AS "start", o.position_end AS "end"
      FROM lemmas l JOIN used ON used.id = l.id JOIN occurrences o ON o.id = used.example JOIN subtitles s ON s.id = o.subtitle_id
      WHERE l.language = ${language} AND l.id > ${after} AND NOT l.removed AND NOT ${lemmaHasMeaning(sql`l.id`)}
        AND l.pos NOT IN (${sql.join(FUNCTION_WORD_POS.map((pos) => sql`${pos}`), sql`, `)})
      ORDER BY used.n DESC, l.id
    `);

  async function estimate(language: LearningLanguage): Promise<NonNullable<ProcessingStatus["estimate"]>> {
    const words = await pending(language);
    const languages = await targets(language);
    const saved = new Set(
      (await db.rows<{ subtitleId: number; surface: string; language: string }>(
        sql`SELECT subtitle_id AS "subtitleId", surface, language FROM line_translations WHERE surface <> ''`,
      )).map((row) => `${row.language}:${row.subtitleId}:${row.surface}`),
    );
    let characters = 0;
    for (const { baseForm, subtitleId, text, start, end } of words) {
      for (const to of languages) {
        const missing = (surface: string) => !saved.has(`${to}:${subtitleId}:${surface}`);
        // Ob die Markierung mitzählt, sagt DeepL nicht, deshalb lieber zu viel
        if (missing(markedKey(start, end))) characters += [...text].length + "<w></w>".length;
        if (missing(baseForm)) characters += [...baseForm].length;
      }
    }
    return { words: words.length, characters };
  }

  /** Speichert die Bedeutung, außer das Wort hat inzwischen eine oder wurde entfernt. */
  const store = (id: number, found: { language: NativeLanguage; meaning: string }[]) =>
    db.transaction(async (tx) => {
      const lemma = await tx.select({ removed: lemmas.removed }).from(lemmas).where(eq(lemmas.id, id)).get();
      const known = await tx.select({ id: lemmaMeanings.id }).from(lemmaMeanings).where(eq(lemmaMeanings.lemmaId, id)).limit(1).get();
      if (!lemma || lemma.removed || known) return false;
      await tx.insert(lemmaMeanings).values(found.map(({ language, meaning }) => ({ lemmaId: id, language: MEANING_LANGUAGES[language], meaning }))).run();
      return true;
    });

  async function translate(language: LearningLanguage, after: number): Promise<void> {
    const words = await pending(language, after);
    const languages = await targets(language);
    let found: number[] = [];
    try {
      for (const [index, { id }] of words.entries()) {
        const { deepl } = deps;
        if (closed || !deepl) return;
        running = { step: "Translating words that are not in the dictionary", percent: Math.floor((index / words.length) * 100) };
        const meanings: { language: NativeLanguage; meaning: string }[] = [];
        for (const to of languages) {
          const meaning = await translator.check(deepl, id, to);
          if (meaning) meanings.push({ language: to, meaning });
        }
        if (meanings.length && (await store(id, meanings))) found.push(id);
        if (found.length >= SYNC_EVERY) {
          await syncStudies(db, { lemmaIds: found });
          found = [];
        }
      }
    } finally {
      // Auch wenn das Kontingent mittendrin ausgeht, ist das bis dahin Gefundene lernbar
      if (found.length && !closed) await syncStudies(db, { lemmaIds: found });
    }
  }

  function enqueue(job: () => Promise<void>) {
    jobs++;
    running ??= { step: "Starting", percent: 0 };
    work = work.then(async () => {
      try {
        if (closed) return;
        error = null;
        await job();
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        console.error("Words:", e);
      } finally {
        jobs--;
        running = jobs ? { step: "Starting", percent: 0 } : null;
      }
    });
  }

  return {
    /** Höchste ID vor einem Import, danach für `processNew` */
    async lastWord(): Promise<number> {
      return (await db.select({ id: max(lemmas.id) }).from(lemmas).get())?.id ?? 0;
    },

    /** Neue Wörter eines Imports, die das Wörterbuch nicht kannte */
    processNew(language: LearningLanguage, after: number): void {
      if (deps.deepl) enqueue(() => translate(language, after));
    },

    /** Alle Wörter noch einmal: erst das Wörterbuch, dann DeepL für den Rest. false, wenn schon etwas läuft. */
    processAll(language: LearningLanguage): boolean {
      const { dictionaryService } = deps;
      if (running || dictionaryService?.busy) return false;
      enqueue(async () => {
        const before = (await pending(language)).length;
        result = null;
        try {
          if (dictionaryService?.recheck(language)) {
            running = { step: "Checking the dictionary", percent: 0 };
            await dictionaryService.idle();
            const failed = (await dictionaryService.status()).error;
            if (failed) throw new Error(failed);
          }
          await translate(language, 0);
        } finally {
          const left = (await pending(language)).length;
          result = { language, found: Math.max(0, before - left), left };
        }
      });
      return true;
    },

    async status(language: LearningLanguage): Promise<ProcessingStatus> {
      if (running) return { running, error, result, estimate: null, usage: null };
      return {
        running,
        error,
        result: result?.language === language ? result : null,
        estimate: await estimate(language),
        usage: (await deps.deepl?.usage().catch(() => null)) ?? null,
      };
    },

    /** Wartet auf die laufende Arbeit (für Tests) */
    idle: () => work,
    async close() {
      closed = true;
      await work;
    },
  };
}
