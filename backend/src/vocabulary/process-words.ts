import { and, eq, isNotNull, max, sql } from "drizzle-orm";

import type { Db } from "../db/index.js";
import { lemmaMeanings, lemmas, serverSettings, users } from "../db/schema.js";
import type { DictionaryService } from "../dictionary/service.js";
import { DEFAULT_NATIVE_LANGUAGE, learningLanguages, MEANING_LANGUAGES, translationLanguage, type LearningLanguage, type NativeLanguage } from "../languages.js";
import { syncStudies } from "../study/studies.js";
import { DeeplError, KEY_REJECTED, MAX_TEXTS, QUOTA_USED_UP, type DeeplClient, type DeeplUsage } from "../translation/deepl.js";
import { markedKey, type LineTranslator, type UnknownWord } from "../translation/line-translator.js";
import { waitingIds } from "./ai-words.js";
import { FUNCTION_WORD_POS } from "./episode-vocabulary.js";
import { lemmaHasMeaning } from "./learnable.js";

/** So viele Wörter gehen zusammen an DeepL. Danach sind ihre Bedeutungen gespeichert und lernbar */
const BATCH = MAX_TEXTS;
/** Schlüssel in server_settings: je Sprache die ID, ab der noch Wörter zu DeepL müssen */
const OPEN_KEY = "openWords";
/** Nach einem Fehler geht es von selbst weiter, erst bald und dann immer seltener */
const RETRY_AFTER_MS = 5 * 60_000;
const MAX_RETRY_AFTER_MS = 60 * 60_000;
const TRANSLATING = "Translating words that are not in the dictionary";

export interface ProcessingStatus {
  running: { step: string; percent: number } | null;
  error: string | null;
  /** Nach einem Fehler: wann es von selbst weitergeht (ISO 8601) und wie viele Wörter noch keine Bedeutung haben */
  waiting: { until: string; words: number } | null;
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
 *
 * Was noch offen ist, steht in der Datenbank. Ist DeepL überlastet oder das Kontingent aufgebraucht, geht es später von
 * selbst weiter, auch nach einem Neustart. Schon Übersetztes ist gespeichert und wird nicht noch einmal geschickt.
 */
export function createWordProcessor(deps: { db: Db; translator: LineTranslator; readonly deepl: DeeplClient | null; dictionaryService?: DictionaryService; retryAfterMs?: number }) {
  const { db, translator } = deps;
  let running: ProcessingStatus["running"] = null;
  let error: string | null = null;
  let result: ProcessingStatus["result"] = null;
  let work: Promise<void> = Promise.resolve();
  const stop = new AbortController();
  /** Seit dem Beginn der laufenden Runde dazugekommen, also noch einmal nachsehen */
  const changed = new Set<LearningLanguage>();
  /** Vor DeepL erst im Wörterbuch nachsehen */
  const recheck = new Set<LearningLanguage>();
  let retry: { timer: ReturnType<typeof setTimeout>; until: Date } | null = null;
  let failures = 0;

  type Open = Partial<Record<LearningLanguage, number>>;
  const readOpen = async (from: Db = db): Promise<Open> =>
    ((await from.select().from(serverSettings).where(eq(serverSettings.key, OPEN_KEY)).get())?.value as Open | undefined) ?? {};
  const changeOpen = (change: (open: Open) => Open) =>
    db.transaction(async (tx) => {
      const open = change(await readOpen(tx));
      await tx.delete(serverSettings).where(eq(serverSettings.key, OPEN_KEY)).run();
      if (Object.keys(open).length) await tx.insert(serverSettings).values({ key: OPEN_KEY, value: open }).run();
    });
  async function markOpen(language: LearningLanguage, after: number) {
    changed.add(language);
    await changeOpen((open) => ({ ...open, [language]: Math.min(after, open[language] ?? after) }));
  }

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
    db.rows<UnknownWord>(sql`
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

  /** Wörter, die auf eine KI warten, kommen nur mit `all` dran: wenn der Admin alle neu verarbeitet */
  async function translate(language: LearningLanguage, after: number, all: boolean): Promise<void> {
    const waiting = all ? new Set<number>() : await waitingIds(db);
    const words = (await pending(language, after)).filter((word) => !waiting.has(word.id));
    const languages = await targets(language);
    for (let i = 0; i < words.length && !stop.signal.aborted; i += BATCH) {
      const { deepl } = deps;
      if (!deepl) return;
      const batch = words.slice(i, i + BATCH);
      const progress = (step: string) => {
        running = { step, percent: Math.floor((i / words.length) * 100) };
      };
      progress(TRANSLATING);
      const patience = { signal: stop.signal, onWait: () => progress("DeepL is busy, continuing in a moment") };
      const meanings = new Map<number, { language: NativeLanguage; meaning: string }[]>();
      for (const to of languages) {
        for (const [id, meaning] of await translator.checkMany(deepl, batch, language, to, patience)) {
          meanings.set(id, [...(meanings.get(id) ?? []), { language: to, meaning }]);
        }
      }
      const found: number[] = [];
      for (const [id, entries] of meanings) if (await store(id, entries)) found.push(id);
      if (found.length) await syncStudies(db, { lemmaIds: found });
      // Es geht voran, also nach dem nächsten Fehler wieder kurz warten
      failures = 0;
    }
  }

  async function checkDictionary(language: LearningLanguage): Promise<void> {
    const { dictionaryService } = deps;
    if (!dictionaryService?.recheck(language)) return;
    running = { step: "Checking the dictionary", percent: 0 };
    await dictionaryService.idle();
    const failed = (await dictionaryService.status()).error;
    if (failed) throw new Error(failed);
  }

  /** Arbeitet alles Offene ab, auch was währenddessen dazukommt. */
  async function drain(): Promise<void> {
    // Beim Start trägt das Wörterbuch vielleicht noch Bedeutungen nach
    await deps.dictionaryService?.idle();
    while (!stop.signal.aborted) {
      const open = await readOpen();
      const language = [...recheck][0] ?? learningLanguages.find((entry) => open[entry] !== undefined);
      if (!language) return;
      const isAll = recheck.delete(language);
      const before = (await pending(language)).length;
      const earlier = !isAll && result?.language === language ? result.found : 0;
      changed.delete(language);
      try {
        if (isAll) await checkDictionary(language);
        const after = open[language];
        if (after !== undefined) {
          // Ohne DeepL bleibt es offen, bis wieder eines eingerichtet ist
          if (!deps.deepl) return;
          await translate(language, after, isAll);
          if (stop.signal.aborted || !deps.deepl) return;
          if (!changed.has(language)) await changeOpen(({ [language]: _done, ...rest }) => rest);
        }
      } finally {
        if (!stop.signal.aborted) {
          const left = (await pending(language)).length;
          result = { language, found: earlier + Math.max(0, before - left), left };
        }
      }
    }
  }

  /** Plant den nächsten Versuch. Ein abgelehnter Schlüssel wird vom Warten nicht besser. */
  function retryLater(cause: unknown) {
    if (!(cause instanceof DeeplError) || cause.status === KEY_REJECTED) return;
    const soon = Math.min(MAX_RETRY_AFTER_MS, (deps.retryAfterMs ?? RETRY_AFTER_MS) * 2 ** failures++);
    const delay = cause.status === QUOTA_USED_UP ? (deps.retryAfterMs ?? MAX_RETRY_AFTER_MS) : soon;
    const timer = setTimeout(() => void resume(), delay);
    timer.unref();
    retry = { timer, until: new Date(Date.now() + delay) };
  }

  /** Nach aufgebrauchtem Kontingent erst weitermachen, wenn wieder etwas da ist. Die Abfrage kostet nichts. */
  let quotaUsedUp = false;
  async function resume(): Promise<void> {
    retry = null;
    if (quotaUsedUp && !stop.signal.aborted) {
      const usage = await deps.deepl?.usage().catch(() => null);
      if (stop.signal.aborted || retry || running) return;
      if (usage?.left === 0) return retryLater(new DeeplError("The DeepL quota is used up", QUOTA_USED_UP));
    }
    start();
  }

  /** Beginnt mit dem Offenen, wenn nicht schon daran gearbeitet wird. */
  function start(): void {
    if (running || stop.signal.aborted) return;
    if (retry) clearTimeout(retry.timer);
    retry = null;
    running = { step: "Starting", percent: 0 };
    work = (async () => {
      try {
        error = null;
        quotaUsedUp = false;
        await drain();
      } catch (e) {
        if (stop.signal.aborted) return;
        error = e instanceof Error ? e.message : String(e);
        quotaUsedUp = e instanceof DeeplError && e.status === QUOTA_USED_UP;
        console.error("Words:", e);
        retryLater(e);
      } finally {
        running = null;
      }
    })();
  }

  return {
    /** Höchste ID vor einem Import, danach für `processNew` */
    async lastWord(): Promise<number> {
      return (await db.select({ id: max(lemmas.id) }).from(lemmas).get())?.id ?? 0;
    },

    /** Neue Wörter eines Imports, die das Wörterbuch nicht kannte */
    async processNew(language: LearningLanguage, after: number): Promise<void> {
      if (!deps.deepl) return;
      await markOpen(language, after);
      // Wartet gerade ein neuer Versuch, kommen sie dabei mit
      if (!retry) start();
    },

    /** Alle Wörter noch einmal: erst das Wörterbuch, dann DeepL für den Rest. false, wenn schon etwas läuft. */
    async processAll(language: LearningLanguage): Promise<boolean> {
      if (running || deps.dictionaryService?.busy) return false;
      recheck.add(language);
      if (deps.deepl) await markOpen(language, 0);
      failures = 0;
      start();
      return true;
    },

    /** Beim Start des Servers: macht weiter, wo es zuletzt aufgehört hat. */
    async resume(): Promise<void> {
      if (Object.keys(await readOpen()).length) start();
    },

    async status(language: LearningLanguage): Promise<ProcessingStatus> {
      if (running) return { running, error, waiting: null, result, estimate: null, usage: null };
      const counted = await estimate(language);
      return {
        running,
        error,
        waiting: retry && { until: retry.until.toISOString(), words: counted.words },
        result: result?.language === language ? result : null,
        estimate: counted,
        usage: (await deps.deepl?.usage().catch(() => null)) ?? null,
      };
    },

    /** Wartet auf die laufende Arbeit (für Tests) */
    idle: () => work,
    async close() {
      stop.abort();
      if (retry) clearTimeout(retry.timer);
      await work;
    },
  };
}
