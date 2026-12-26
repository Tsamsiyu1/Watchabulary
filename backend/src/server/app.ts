import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions, type onRequestAsyncHookHandler } from "fastify";
import { existsSync } from "node:fs";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { BOOK, BOOK_UNIT, examTaskTypes, learningModes, newCardOrders, reportReasons, themes, type NewCardOrder, type ExamTaskType, type LearningMode, type Theme, type ThemeColors } from "../db/schema.js";
import { createAutoImport } from "../import/auto-import.js";
import { ImportConflictError, importSubtitles, replaceSubtitles, WrongLanguageError } from "../import/import-subtitles.js";
import type { DictionaryService } from "../dictionary/service.js";
import type { Dictionary } from "../lib/japanese/dictionary.js";
import { grammarLabels } from "../lib/japanese/grammar.js";
import { canLearn, DEFAULT_LEARNING_LANGUAGE, DEFAULT_NATIVE_LANGUAGE, LANGUAGE_NAMES, learningLanguages, nativeLanguages, toLearningLanguage, type LearningLanguage } from "../languages.js";
import { EnglishTokenizer } from "../lib/english/tokenize.js";
import type { ImportWith, ToolsFor } from "../lib/language-tools.js";
import type { Tokenizer } from "../lib/japanese/tokenize.js";
import { decodeSubtitleFile } from "../lib/subtitles/decode.js";
import { requireLibrary } from "../media/libraries.js";
import { deleteMedia, deleteMediaUnit, getMedia, getMediaUnit, listMedia } from "../media/media.js";
import { fromNodeHeaders } from "better-auth/node";

import { CLIENT_IP_HEADER, type Auth } from "../auth/auth.js";
import type { JellyfinClient, JellyfinSession } from "../jellyfin/client.js";
import { DEFAULT_SCENE_SETTINGS } from "../jellyfin/scene.js";
import { refreshTmdbArtwork } from "../artwork/artwork.js";
import { TmdbError, type TmdbClient } from "../artwork/tmdb.js";
import type { SubtitleProvider } from "../subtitle-providers/provider.js";
import { DeeplError, type DeeplClient } from "../translation/deepl.js";
import { canSeeSubtitle, hasPermission } from "../users/access.js";
import { refreshAgeRating, type RatingSources } from "../media/ratings.js";
import { createLineTranslator } from "../translation/line-translator.js";
import { registerAdminRoutes } from "./admin-routes.js";
import { ACCOUNT_STATS_PATH, registerApiTokenRoutes } from "./api-token-routes.js";
import type { BookOrbitClient } from "../bookorbit/client.js";
import { registerBackupRoutes } from "./backup-routes.js";
import { registerBookRoutes } from "./book-routes.js";
import { registerJellyfinRoutes } from "./jellyfin-routes.js";
import { registerListRoutes } from "./list-routes.js";
import { registerPushRoutes } from "./push-routes.js";
import type { ServerSettings } from "./settings.js";
import { createPushSender, type PushSender } from "../reminders/push.js";
import { progressStatuses, setProgress, type ProgressStatus } from "../users/users.js";
import {
  getAvailableLanguages, getChosenLanguages, getExamTasks, getLargePlayer, getLearningLanguage, getLearningMode, getNativeLanguage, getNewCardOrder,
  getNewCardsPerDay, getNewWordRounds,
  getProgressPositions,
  getSetupDone,
  getTheme,
  isExamTasks,
  isThemeColors,
  MAX_NEW_CARDS_PER_DAY,
  setExamTasks, setLanguages, setLargePlayer, setLearningMode, setNewCardOrder,
  setNewCardsPerDay, setNewWordRounds,
  setProgressPositions,
  setSetupDone,
  setTheme,
} from "../users/settings.js";
import { jlptCards, listCards } from "../study/jlpt-cards.js";
import { preparationCards } from "../study/preparation-cards.js";
import { listStudies, startStudy, stopStudy, studyingMedia, studyingSeason, studyingUnit, syncStudies, type StudyTarget } from "../study/studies.js";
import { addExtraNewCards, answerCard, getNextCard, getOtherScene, getUpcomingExample, getReviewCounts, ratings, ReviewError } from "../review/review.js";
import { finishBrushUpWord, finishExamWord, getBrushUp, getExam, type ExamTask, type ListeningOptions } from "../review/exam.js";
import { getNewWordRound } from "../review/new-word-round.js";
import { checkTypedAnswer } from "../review/typed-answer.js";
import { getComprehension } from "../vocabulary/comprehension.js";
import { getLearningStats, timeZoneFrom } from "../stats/stats.js";
import { getEpisodeVocabulary } from "../vocabulary/episode-vocabulary.js";
import { getJlptStats } from "../vocabulary/jlpt.js";
import { getJlptVocabulary } from "../vocabulary/jlpt-vocabulary.js";
import { createWordProcessor } from "../vocabulary/process-words.js";
import { MAX_NOTE, reportWord } from "../vocabulary/reports.js";
import { findScene, listPlaces } from "../vocabulary/words.js";
import { AI_WAIT_MS, holdNewWords, releaseAiWords } from "../vocabulary/ai-words.js";
import { isLearnable } from "../vocabulary/learnable.js";
import { getKanji, isKanji } from "../kanji/kanji.js";
import { getSentenceGrammar } from "../vocabulary/sentence-grammar.js";
import { getLearnerWords } from "../vocabulary/sentence-words.js";
import { emptyProgress, getKnownWords, getOverallProgress, getProgress, NO_SEASON } from "../vocabulary/progress.js";
import { getPositions } from "../vocabulary/positions.js";
import { getUpNext } from "../vocabulary/up-next.js";
import { getLines, getOccurrences, getSubtitleContext } from "../vocabulary/occurrences.js";

const typedSchema = z.object({
  text: z.string().max(200),
  subtitleId: z.number().int().positive().optional(),
  positionStart: z.number().int().min(0).optional(),
});

const reportSchema = z.object({
  reason: z.enum(reportReasons),
  note: z.string().max(MAX_NOTE).default(""),
  /** Der Satz auf der Karte und wo das Wort darin steht */
  subtitleId: z.number().int().positive().optional(),
  positionStart: z.number().int().min(0).optional(),
});

export interface AppDependencies {
  db: Db;
  /** Textanalyse und Wörterbuch für Japanisch */
  tokenizer: Tokenizer;
  dictionary: Dictionary | null;
  /** Englisch-deutsches Wörterbuch */
  englishDictionary?: Dictionary | null;
  /** Optional: Installation und Stand der Wörterbücher für die Server-Einstellungen */
  dictionaryService?: DictionaryService;
  /** Pause, bevor offene Wörter wieder zu DeepL gehen (für Tests) */
  wordRetryMs?: number;
  /** Gebautes Frontend (frontend/dist), wird unter / ausgeliefert */
  staticDir?: string;
  /** Better Auth, siehe auth/auth.ts */
  auth: Auth;
  /** Optionaler Jellyfin-Server (Import, Szenen) */
  jellyfin?: JellyfinClient | null;
  /** Das Jellyfin-Konto, das der Admin für alle angemeldet hat */
  jellyfinSession?: JellyfinSession | null;
  /** Optional: TMDB für Poster von Medien ohne Jellyfin */
  tmdb?: TmdbClient | null;
  /** Optional: Untertitelsuche im Netz (Jimaku, OpenSubtitles) */
  subtitleProviders?: SubtitleProvider[];
  /** Optional: Übersetzung der Sätze auf den Lernkarten */
  deepl?: DeeplClient | null;
  /** Optional: Bücher aus BookOrbit importieren */
  bookorbit?: BookOrbitClient | null;
  /** Vom Admin änderbare Einstellungen */
  settings?: ServerSettings;
  /** Versand der Erinnerungen, Standard: über die Push-Dienste der Browser */
  push?: PushSender;
  logger?: FastifyServerOptions["logger"];
}

declare module "fastify" {
  interface FastifyRequest {
    /** Angemeldeter Nutzer, gesetzt vom Auth-Hook */
    userId: number;
    isAdmin: boolean;
  }
}

/** Routen außerhalb von /api/auth, die ohne Anmeldung erreichbar sind. ACCOUNT_STATS_PATH prüft selbst das API-Token. */
const PUBLIC_ROUTES = new Set(["/api/health", ACCOUNT_STATS_PATH]);

/** Maximale Größe einer Untertiteldatei. */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const isMode = (value: unknown): value is LearningMode =>
  typeof value === "string" && (learningModes as readonly string[]).includes(value);

const isStatus = (value: unknown): value is ProgressStatus =>
  typeof value === "string" && (progressStatuses as readonly string[]).includes(value);

const toId = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** Staffel aus der Adresse: Nummer, "none" (null) oder nicht angegeben (undefined). */
const toSeason = (value: string | undefined) => (value === undefined ? undefined : value === "none" ? null : Number(value));

const optionalNumber = (value: string | undefined) => {
  if (value === undefined || value.trim() === "") return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
};

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { db } = deps;

  // Die Wörterbücher bei jeder Anfrage lesen, sie können im laufenden Betrieb dazukommen
  const toolsFor: ToolsFor = async (language) =>
    language === "en"
      ? { tokenizer: await EnglishTokenizer.create(), dictionary: deps.englishDictionary ?? null }
      : { tokenizer: deps.tokenizer, dictionary: deps.dictionary };
  const translator = createLineTranslator(db);
  const words = createWordProcessor({
    db,
    translator,
    get deepl() {
      return deps.deepl ?? null;
    },
    dictionaryService: deps.dictionaryService,
    retryAfterMs: deps.wordRetryMs,
  });
  const importWith: ImportWith = async (language, action, onNewWords = (after) => words.processNew(language, after)) => {
    const tools = await toolsFor(language);
    const lastWord = await words.lastWord();
    const result = await action(tools);
    // Ohne Wörterbuch fehlt fast jede Bedeutung, das wäre für DeepL viel zu viel
    if (deps.settings?.values.aiWords) await holdNewWords(db, language, lastWord);
    else if (tools.dictionary) await onNewWords(lastWord);
    if (!tools.dictionary) deps.dictionaryService?.complete(language);
    return result;
  };
  /** Ohne KI weiter: wie nach einem Import ohne Warten */
  const processNew = async (language: LearningLanguage, after: number) => {
    if ((await toolsFor(language)).dictionary) await words.processNew(language, after);
  };
  const processWaiting = (filter: { language?: LearningLanguage; before?: number }) => releaseAiWords(db, processNew, filter);
  /** Lesungen über dem Satz einer Lernkarte */
  const withFurigana = async <T extends { text: string }>(userId: number, examples: T[]) => {
    const { tokenizer } = await toolsFor(await getLearningLanguage(db, userId));
    return examples.map((example) => ({ ...example, furigana: tokenizer.furigana(example.text) }));
  };

  // Nicht jede Anfrage protokollieren (Statuscheck alle 30 Sekunden, Videostücke), nur was am Server schiefgeht
  const app = Fastify({ logger: deps.logger ?? false, logController: new LogController({ disableRequestLogging: true }) });
  app.addHook("onError", async (request, _reply, error) => {
    if ((error.statusCode ?? 500) >= 500) request.log.error(error);
  });
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode < 500) return;
    request.log.error({ method: request.method, path: request.url.split("?")[0], status: reply.statusCode }, "request failed");
  });

  const { auth } = deps;

  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  // --- Anmeldung (Better Auth) -----------------------------------------

  app.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    async handler(request, reply) {
      const url = new URL(request.url, `${request.protocol}://${request.host}`);
      const headers = fromNodeHeaders(request.headers);
      headers.delete("content-length");
      headers.set(CLIENT_IP_HEADER, request.ip);
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
        }),
      );
      reply.status(response.status);
      response.headers.forEach((value, key) => {
        if (key !== "set-cookie") reply.header(key, value);
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) reply.header("set-cookie", cookies);
      return reply.send(response.body ? await response.text() : null);
    },
  });

  app.decorateRequest("userId", 0);
  app.decorateRequest("isAdmin", false);

  app.addHook("onRequest", async (request, reply) => {
    // Muster der getroffenen Route statt request.url: Der Router dekodiert den
    // Pfad, "/%61pi/media" käme sonst an der Prüfung vorbei.
    const path = request.routeOptions.url;
    if (!path?.startsWith("/api/") || path.startsWith("/api/auth/") || PUBLIC_ROUTES.has(path)) return;

    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) return reply.code(401).send({ error: "Not signed in" });
    request.userId = Number(session.user.id);
    request.isAdmin = session.user.isAdmin === true;
    if (path.startsWith("/api/admin/") && !request.isAdmin) return reply.code(403).send({ error: "Admins only" });
  });

  /** Für Routen, die die gemeinsame Bibliothek ändern (läuft nach der Anmeldeprüfung). */
  const requireAdmin: onRequestAsyncHookHandler = async (request, reply) => {
    if (!request.isAdmin) return reply.code(403).send({ error: "Admins only" });
  };

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/grammar-labels", async () => grammarLabels);

  // --- Einstellungen ---------------------------------------------------

  /** Vom Admin freigegebene Lernsprachen */
  const activeLanguages = () => deps.settings?.values.activeLanguages ?? learningLanguages;

  const settingsOf = async (userId: number) => {
    // null, solange noch nichts gewählt ist. Dann fragt das Frontend gleich nach der ersten Anmeldung.
    const { native: nativeLanguage, learning: learningLanguage } = await getChosenLanguages(db, userId);
    return {
      nativeLanguage,
      learningLanguage,
      activeLanguages: activeLanguages(),
      availableLanguages: await getAvailableLanguages(db, userId, activeLanguages()),
      learningMode: await getLearningMode(db, userId),
      newCardsPerDay: await getNewCardsPerDay(db, userId),
      newCardOrder: await getNewCardOrder(db, userId),
      largePlayer: await getLargePlayer(db, userId),
      ...(await getTheme(db, userId)),
      progressPositions: await getProgressPositions(db, userId),
      examTasks: await getExamTasks(db, userId),
      newWordRounds: await getNewWordRounds(db, userId),
      setupDone: await getSetupDone(db, userId),
    };
  };

  app.get("/api/settings", async (request) => await settingsOf(request.userId));

  app.put<{ Body: { nativeLanguage?: string; learningLanguage?: string | null; learningMode?: string; newCardsPerDay?: number; newCardOrder?: NewCardOrder; largePlayer?: boolean; theme?: Theme; themeColors?: ThemeColors; progressPositions?: boolean; examTasks?: ExamTaskType[]; newWordRounds?: boolean; setupDone?: boolean } }>("/api/settings", async (request, reply) => {
    const { learningMode: mode, newCardsPerDay, newCardOrder, largePlayer, theme, themeColors, progressPositions, examTasks, newWordRounds, setupDone } = request.body ?? {};
    const current = await getChosenLanguages(db, request.userId);
    const native = nativeLanguages.find((language) => language === (request.body?.nativeLanguage ?? current.native ?? DEFAULT_NATIVE_LANGUAGE));
    // null: Es gibt noch nichts zu lernen, die Sprache wird später gewählt
    const wanted = request.body?.learningLanguage === undefined ? current.learning : request.body.learningLanguage;
    const learning = toLearningLanguage(wanted);
    if (!native || (wanted !== null && !learning)) return reply.code(400).send({ error: "Unknown language" });
    if (learning && learning !== current.learning && !activeLanguages().includes(learning)) {
      return reply.code(400).send({ error: `${LANGUAGE_NAMES[learning]} is not active on this server` });
    }
    if (learning && !canLearn(native, learning)) return reply.code(400).send({ error: "Choose a language to learn that is not your own language" });
    if (mode !== undefined && !isMode(mode)) {
      return reply.code(400).send({ error: `learningMode must be ${learningModes.join(" or ")}` });
    }
    if (
      newCardsPerDay !== undefined &&
      (!Number.isInteger(newCardsPerDay) || newCardsPerDay < 0 || newCardsPerDay > MAX_NEW_CARDS_PER_DAY)
    ) {
      return reply.code(400).send({ error: `newCardsPerDay must be between 0 and ${MAX_NEW_CARDS_PER_DAY}` });
    }
    if (newCardOrder !== undefined && !newCardOrders.includes(newCardOrder)) {
      return reply.code(400).send({ error: `newCardOrder must be one of ${newCardOrders.join(", ")}` });
    }
    if (largePlayer !== undefined && typeof largePlayer !== "boolean") {
      return reply.code(400).send({ error: "largePlayer must be true or false" });
    }
    if (progressPositions !== undefined && typeof progressPositions !== "boolean") {
      return reply.code(400).send({ error: "progressPositions must be true or false" });
    }
    if (examTasks !== undefined && !isExamTasks(examTasks)) {
      return reply.code(400).send({ error: `examTasks needs at least one of ${examTaskTypes.join(", ")}` });
    }
    if (newWordRounds !== undefined && typeof newWordRounds !== "boolean") {
      return reply.code(400).send({ error: "newWordRounds must be true or false" });
    }
    if (setupDone !== undefined && typeof setupDone !== "boolean") {
      return reply.code(400).send({ error: "setupDone must be true or false" });
    }
    if (theme !== undefined && !themes.includes(theme)) {
      return reply.code(400).send({ error: `theme must be one of ${themes.join(", ")}` });
    }
    if (themeColors !== undefined && !isThemeColors(themeColors)) {
      return reply.code(400).send({ error: "themeColors needs background and accent as #rrggbb" });
    }
    if (request.body?.nativeLanguage !== undefined || request.body?.learningLanguage !== undefined) {
      await setLanguages(db, request.userId, { native, learning });
      if (learning) deps.dictionaryService?.installIfMissing(learning);
      // Was in dieser Sprache gelernt wird, kann inzwischen neue Folgen haben
      if (learning !== current.learning) await syncStudies(db, { userId: request.userId });
    }
    if (mode !== undefined && mode !== (await getLearningMode(db, request.userId))) {
      await setLearningMode(db, request.userId, mode);
      // Formen und Grundformen sind eigene Karten
      await syncStudies(db, { userId: request.userId });
    }
    if (newCardsPerDay !== undefined) await setNewCardsPerDay(db, request.userId, newCardsPerDay);
    if (newCardOrder !== undefined) await setNewCardOrder(db, request.userId, newCardOrder);
    if (largePlayer !== undefined) await setLargePlayer(db, request.userId, largePlayer);
    if (progressPositions !== undefined) await setProgressPositions(db, request.userId, progressPositions);
    if (examTasks !== undefined) await setExamTasks(db, request.userId, examTasks);
    if (newWordRounds !== undefined) await setNewWordRounds(db, request.userId, newWordRounds);
    if (setupDone !== undefined) await setSetupDone(db, request.userId, setupDone);
    if (theme !== undefined || themeColors !== undefined) {
      await setTheme(db, request.userId, {
        theme,
        themeColors: themeColors && { background: themeColors.background, accent: themeColors.accent },
      });
    }
    return await settingsOf(request.userId);
  });

  // --- Vokabeltrainer --------------------------------------------------

  type ReviewQuery = { Querystring: { mediaUnitId?: string; mediaId?: string; season?: string; jlpt?: string; prepare?: string; list?: string; dayStart?: string; ahead?: string; audio?: string } };

  /** Lernbereich aus der Anfrage: Modus des Nutzers, optional Episode, Serie, Staffel, JLPT-Stufe, Vokabelliste oder Vorbereitung auf die Episode, Tagesbeginn beim Nutzer. */
  const reviewScope = async (request: { userId: number; query: ReviewQuery["Querystring"] }) => {
    const dayStart = new Date(request.query.dayStart ?? "");
    const ahead = new Date(request.query.ahead ?? "");
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    const mode = await getLearningMode(db, request.userId);
    const { jlpt } = request.query;
    const level = jlpt === "all" ? jlpt : /^[1-6]$/.test(jlpt ?? "") ? Number(jlpt) : null;
    const listId = request.query.list ? toId(request.query.list) : null;
    const mediaUnitId = request.query.mediaUnitId ? toId(request.query.mediaUnitId) : null;
    const mediaId = request.query.mediaId ? toId(request.query.mediaId) : null;
    if ((mediaUnitId && !(await getMediaUnit(db, mediaUnitId, request.userId))) || (mediaId && !(await getMedia(db, mediaId, request.userId)))) {
      throw Object.assign(new Error("This title does not exist or is not shared with you"), { statusCode: 404 });
    }
    const prepare = request.query.prepare === "true" && mediaUnitId !== null;
    return {
      mode,
      ...(listId ? { listId, cards: await listCards(db, request.userId, mode, listId) } : {}),
      ...(level ? { cards: await jlptCards(db, request.userId, mode, level), allVideos: true } : {}),
      ...(prepare ? { cards: await preparationCards(db, request.userId, mode, mediaUnitId), cardsInOrder: true } : {}),
      mediaUnitId,
      mediaId,
      season: toSeason(request.query.season),
      dayStart: Number.isNaN(dayStart.getTime()) ? fallback : dayStart,
      ahead: Number.isNaN(ahead.getTime()) ? null : ahead,
    };
  };

  app.get<ReviewQuery>("/api/review/counts", async (request) =>
    await getReviewCounts(db, request.userId, await reviewScope(request)),
  );

  app.get<ReviewQuery>("/api/review/next", async (request) => {
    const scope = await reviewScope(request);
    const card = await getNextCard(db, request.userId, scope);
    return {
      card: card && { ...card, examples: await withFurigana(request.userId, card.examples) },
      counts: await getReviewCounts(db, request.userId, scope),
    };
  });

  /** Für das Hörverständnis. `audio=true` schickt ein Gerät, das Szenen abspielen kann. */
  const listeningFor = async ({ userId, query }: { userId: number; query: ReviewQuery["Querystring"] }): Promise<ListeningOptions> => ({
    audio: query.audio === "true",
    sentences: translator.sentences(deps.deepl ?? null, userId, await getNativeLanguage(db, userId), await getLearningLanguage(db, userId)),
  });

  /** Neue Wörter für eine Runde mit wechselnden Aufgaben, leer, wenn heute keine mehr drankommen */
  app.get<ReviewQuery>("/api/review/new-words", async (request) => {
    const words = await getNewWordRound(db, request.userId, await reviewScope(request), await listeningFor(request));
    return await Promise.all(words.map(async (word) => ({ ...word, card: { ...word.card, examples: await withFurigana(request.userId, word.card.examples) } })));
  });

  /** Vorlernen: heute noch ein paar neue Karten über das Tageslimit hinaus */
  app.post<ReviewQuery & { Body: { count?: number } }>("/api/review/extra", async (request, reply) => {
    try {
      await addExtraNewCards(db, request.userId, request.body?.count ?? 0, await reviewScope(request));
    } catch (error) {
      if (error instanceof ReviewError) return reply.code(400).send({ error: error.message });
      throw error;
    }
    return reply.code(204).send();
  });

  /** Szene der voraussichtlich nächsten Karte. Eigene Anfrage, damit die aktuelle nicht darauf wartet. */
  app.get<ReviewQuery & { Params: { id: string } }>("/api/review/:id/upcoming", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id) return reply.code(400).send({ error: "Invalid ID" });
    return { example: await getUpcomingExample(db, request.userId, id, await reviewScope(request)) };
  });

  /** Meldet dem Admin, dass mit dem Wort der Karte etwas nicht stimmt. */
  app.post<{ Params: { id: string } }>("/api/review/:id/report", async (request, reply) => {
    const id = toId(request.params.id);
    const input = reportSchema.safeParse(request.body);
    if (!id || !input.success) return reply.code(400).send({ error: "Invalid request" });
    return (await reportWord(db, request.userId, id, input.data)) ? reply.code(204).send() : reply.code(404).send({ error: "Card not found" });
  });

  /** Lückentext: vergleicht das getippte Wort mit dem im Satz. Bewertet wird die Karte erst danach vom Nutzer. */
  app.post<{ Params: { id: string } }>("/api/review/:id/typed", async (request, reply) => {
    const id = toId(request.params.id);
    const input = typedSchema.safeParse(request.body);
    if (!id || !input.success) return reply.code(400).send({ error: "Invalid request" });
    const { subtitleId } = input.data;
    const { tokenizer } = await toolsFor(await getLearningLanguage(db, request.userId));
    const visible = subtitleId === undefined || (await canSeeSubtitle(db, request.userId, subtitleId));
    const result = visible ? await checkTypedAnswer(db, tokenizer, request.userId, id, input.data) : null;
    return result ?? reply.code(404).send({ error: "Card not found" });
  });

  /** Eine andere Videostelle zum Wort der Karte, reihum nach `previous` (Untertitelzeile). */
  app.get<{ Params: { id: string }; Querystring: ReviewQuery["Querystring"] & { previous?: string } }>("/api/review/:id/scene", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id) return reply.code(400).send({ error: "Invalid ID" });
    const example = await getOtherScene(db, request.userId, id, await reviewScope(request), toId(request.query.previous ?? "") ?? undefined);
    return example ? (await withFurigana(request.userId, [example]))[0] : reply.code(404).send({ error: "No other scene for this word" });
  });

  /** Satz und Wort auf der Lernkarte übersetzt. Eigene Anfrage, damit die Karte nicht auf DeepL wartet. */
  app.get<{ Params: { id: string }; Querystring: { start?: string; end?: string } }>(
    "/api/subtitles/:id/translation",
    async (request, reply) => {
      if (!deps.deepl) return reply.code(404).send({ error: "DeepL is not set up" });
      const id = toId(request.params.id);
      const start = optionalNumber(request.query.start);
      const end = optionalNumber(request.query.end);
      if (!id || start === null || end === null) return reply.code(400).send({ error: "Invalid request" });
      if (!(await canSeeSubtitle(db, request.userId, id))) return reply.code(404).send({ error: "Word not found" });
      try {
        return (await translator.line(deps.deepl, id, { start, end }, await getNativeLanguage(db, request.userId))) ?? reply.code(404).send({ error: "Word not found" });
      } catch (error) {
        if (error instanceof DeeplError) return reply.code(502).send({ error: error.message });
        throw error;
      }
    },
  );

  /** Was die Vokabel an dieser Stelle in den schon übersetzten Sätzen heißt, gleiche Bedeutungen zusammengefasst */
  app.get<{ Params: { id: string }; Querystring: { start?: string } }>("/api/subtitles/:id/meanings", async (request, reply) => {
    const id = toId(request.params.id);
    const start = optionalNumber(request.query.start);
    if (!id || start === null) return reply.code(400).send({ error: "Invalid request" });
    if (!(await canSeeSubtitle(db, request.userId, id))) return reply.code(404).send({ error: "Subtitle not found" });
    return await translator.meanings(id, start, await getNativeLanguage(db, request.userId), request.userId);
  });

  /** Wörter einer Untertitelzeile mit Bedeutungen und Lernstand, zum Anklicken auf der Lernkarte und im Player */
  app.get<{ Params: { id: string } }>("/api/subtitles/:id/words", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id) return reply.code(400).send({ error: "Invalid ID" });
    if (!(await canSeeSubtitle(db, request.userId, id))) return reply.code(404).send({ error: "Subtitle not found" });
    return await getLearnerWords(db, id, {
      userId: request.userId,
      mode: await getLearningMode(db, request.userId),
      native: await getNativeLanguage(db, request.userId),
    });
  });

  /** Satzmuster einer Untertitelzeile (〜てしまう) mit Erklärung, für die Rückseite der Lernkarte */
  app.get<{ Params: { id: string } }>("/api/subtitles/:id/grammar", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id) return reply.code(400).send({ error: "Invalid ID" });
    if (!(await canSeeSubtitle(db, request.userId, id))) return reply.code(404).send({ error: "Subtitle not found" });
    const { userId } = request;
    return await getSentenceGrammar(db, deps.tokenizer, id, await getLearningLanguage(db, userId), await getNativeLanguage(db, userId));
  });

  app.post<{ Params: { progressId: string }; Body: { rating?: string } }>(
    "/api/review/:progressId",
    async (request, reply) => {
      const progressId = toId(request.params.progressId);
      const rating = request.body?.rating;
      if (!progressId || !rating || !(rating in ratings)) {
        return reply.code(400).send({ error: `rating must be one of ${Object.keys(ratings).join(", ")}` });
      }
      try {
        return await answerCard(db, request.userId, progressId, ratings[rating as keyof typeof ratings]);
      } catch (error) {
        if (error instanceof ReviewError) return reply.code(404).send({ error: error.message });
        throw error;
      }
    },
  );

  const tasksWithFurigana = (userId: number, tasks: ExamTask[]) =>
    Promise.all(tasks.map(async (task) => ({ ...task, card: { ...task.card, examples: await withFurigana(userId, task.card.examples) } })));

  // Prüfung über fertig geübte Wörter (leer, wenn es zu wenige sind) und Auffrischen, dazu das Ergebnis je Wort
  for (const { path, load, finish } of [
    { path: "/api/exam", load: getExam, finish: finishExamWord },
    { path: "/api/brush-up", load: getBrushUp, finish: finishBrushUpWord },
  ]) {
    app.get<ReviewQuery>(path, async (request) => await tasksWithFurigana(request.userId, await load(db, request.userId, await reviewScope(request), await listeningFor(request))));

    app.post<{ Params: { progressId: string }; Body: { passed?: boolean } }>(`${path}/:progressId`, async (request, reply) => {
      const progressId = toId(request.params.progressId);
      const passed = request.body?.passed;
      if (!progressId || typeof passed !== "boolean") return reply.code(400).send({ error: "Invalid request" });
      return (await finish(db, request.userId, progressId, passed)) ? reply.code(204).send() : reply.code(404).send({ error: "Card not found" });
    });
  }

  /** Eine Folge lernen (PUT) oder nicht mehr lernen (DELETE) */
  app.route<{ Params: { id: string } }>({
    method: ["PUT", "DELETE"],
    url: "/api/media-units/:id/study",
    async handler(request, reply) {
      const id = toId(request.params.id);
      if (!id || !(await getMediaUnit(db, id, request.userId))) return reply.code(404).send({ error: "Episode not found" });
      return await changeStudy(request, { mediaUnitId: id });
    },
  });

  /** Ganze Serie oder Film lernen, mit `season` nur eine Staffel ("none" = Folgen ohne Staffel). */
  app.route<{ Params: { id: string }; Querystring: { season?: string } }>({
    method: ["PUT", "DELETE"],
    url: "/api/media/:id/study",
    async handler(request, reply) {
      const id = toId(request.params.id);
      const entry = id && (await getMedia(db, id, request.userId));
      if (!entry) return reply.code(404).send({ error: "Not found" });
      const season = toSeason(request.query.season);
      if (season !== undefined && !entry.units.some((unit) => unit.season === season)) {
        return reply.code(404).send({ error: "Season not found" });
      }
      return await changeStudy(request, { mediaId: entry.id, season });
    },
  });

  async function changeStudy(request: { method: string; userId: number }, target: StudyTarget) {
    if (request.method === "PUT") return { added: await startStudy(db, request.userId, target) };
    await stopStudy(db, request.userId, target);
    return { added: 0 };
  }

  /** Bei jeder Anfrage gelesen, der Admin kann die Verbindungen ändern */
  const ratingSources = (): RatingSources => ({ jellyfin: deps.jellyfin ?? null, jellyfinSession: deps.jellyfinSession ?? null, tmdb: deps.tmdb ?? null });

  /** Altersfreigabe mit der ersten Folge holen, damit nicht jede weitere noch einmal nachfragt. Der Import gilt auch ohne. */
  async function rateNewTitle(mediaId: number) {
    const entry = await getMedia(db, mediaId);
    if (!entry || entry.ageRating !== null || entry.units.length > 1) return;
    await refreshAgeRating(db, ratingSources(), mediaId).catch((error) => app.log.warn({ error }, "Loading the age rating failed"));
  }

  // --- Medien ----------------------------------------------------------

  /** Bibliothek mit Lernfortschritt pro Serie/Film und pro Episode (im Lernmodus des Nutzers). */
  app.get("/api/media", async (request) => {
    const mode = await getLearningMode(db, request.userId);
    const byUnit = await getProgress(db, request.userId, mode, "unit");
    const byMedia = await getProgress(db, request.userId, mode, "media");
    const studied = await listStudies(db, request.userId);
    return (await listMedia(db, request.userId)).map((entry) => ({
      ...entry,
      progress: byMedia.get(entry.id) ?? emptyProgress(),
      studying: studyingMedia(studied, entry.id),
      units: entry.units.map((unit) => ({ ...unit, progress: byUnit.get(unit.id) ?? emptyProgress(), studying: studyingUnit(studied, unit) })),
    }));
  });

  /** Alles, was der Nutzer sehen darf, danach sortiert, wie viel er schon versteht */
  app.get("/api/up-next", async (request) => await getUpNext(db, request.userId, await getLearningMode(db, request.userId)));

  /** Eine Serie bzw. ein Film mit Folgen, Bildern und Fortschritt. */
  app.get<{ Params: { id: string } }>("/api/media/:id", async (request, reply) => {
    const id = toId(request.params.id);
    const entry = id && (await getMedia(db, id, request.userId));
    if (!entry) return reply.code(404).send({ error: "Not found" });
    const mode = await getLearningMode(db, request.userId);
    const byUnit = await getProgress(db, request.userId, mode, "unit");
    const studied = await listStudies(db, request.userId);
    return {
      ...entry,
      studying: studyingMedia(studied, entry.id),
      progress: (await getProgress(db, request.userId, mode, "media", entry.id)).get(entry.id) ?? emptyProgress(),
      units: entry.units.map((unit) => ({ ...unit, progress: byUnit.get(unit.id) ?? emptyProgress(), studying: studyingUnit(studied, unit) })),
      // Je Staffel zählt jedes Wort einmal, die Summe der Folgen wäre zu hoch
      seasons: [...(await getProgress(db, request.userId, mode, "season", entry.id))].map(([season, progress]) => ({
        season: season === NO_SEASON ? null : season,
        progress,
        studying: studyingSeason(studied, entry.id, season === NO_SEASON ? null : season),
      })),
    };
  });

  /** Wo in den Folgen die gelernten Wörter liegen. Eigene Anfrage, damit die Seite nicht darauf wartet. */
  app.get<{ Params: { id: string } }>("/api/media/:id/positions", async (request, reply) => {
    const id = toId(request.params.id);
    const positions = id && (await getPositions(db, request.userId, await getLearningMode(db, request.userId), { mediaId: id }));
    return positions || reply.code(404).send({ error: "Not found" });
  });

  /** Dasselbe für eine Folge */
  app.get<{ Params: { id: string } }>("/api/media-units/:id/positions", async (request, reply) => {
    const id = toId(request.params.id);
    const positions = id && (await getPositions(db, request.userId, await getLearningMode(db, request.userId), { unitId: id }));
    return positions ? positions.media : reply.code(404).send({ error: "Episode not found" });
  });

  /** Alles Importierte in allen Sprachen, für die Verwaltung */
  app.get("/api/admin/media", async () => await listMedia(db));

  /** Ein ganzes Werk löschen, z. B. ein Buch mit allen Kapiteln */
  app.delete<{ Params: { id: string } }>("/api/media/:id", { onRequest: requireAdmin }, async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !(await deleteMedia(db, id))) return reply.code(404).send({ error: "Not found" });
    return reply.code(204).send();
  });

  const dictionaryState = async (userId: number) => {
    const { native, learning } = await getChosenLanguages(db, userId);
    // Solange es noch keine Lernsprache gibt, fehlt auch kein Wörterbuch
    if (native && !learning) return "ready";
    if ((await toolsFor(learning ?? DEFAULT_LEARNING_LANGUAGE)).dictionary) return "ready";
    return deps.dictionaryService?.busy ? "loading" : "missing";
  };

  app.get("/api/features", async (request) => ({
    tmdb: Boolean(deps.tmdb),
    jellyfin: Boolean(deps.jellyfin),
    dictionary: await dictionaryState(request.userId),
    translation: Boolean(deps.deepl),
    bookorbit: Boolean(deps.bookorbit),
  }));

  /** Bilder von TMDB (neu) laden, optional mit fester TMDB-ID, falls die Suche danebenlag. */
  app.post<{ Params: { id: string }; Body: { tmdbId?: number; type?: string } }>(
    "/api/media/:id/artwork",
    { onRequest: requireAdmin },
    async (request, reply) => {
      const { tmdb } = deps;
      if (!tmdb) return reply.code(404).send({ error: "No TMDB API key configured (TMDB_API_KEY)" });
      const id = toId(request.params.id);
      if (!id || !(await getMedia(db, id))) return reply.code(404).send({ error: "Not found" });
      const { tmdbId, type } = request.body ?? {};
      const override =
        Number.isInteger(tmdbId) && (type === "tv" || type === "movie") ? { tmdbId: tmdbId as number, type } : undefined;
      try {
        const found = await refreshTmdbArtwork(db, tmdb, id, override);
        if (!found) return reply.code(404).send({ error: "Nothing found on TMDB" });
      } catch (error) {
        if (error instanceof TmdbError) return reply.code(502).send({ error: error.message });
        throw error;
      }
      return await getMedia(db, id);
    },
  );

  /** Serie, Wiederholungen pro Tag und Vorschau. `timeZone` wie "Europe/Berlin", sonst gilt die des Servers. */
  app.get<{ Querystring: { timeZone?: string } }>("/api/stats", async (request, reply) => {
    const timeZone = timeZoneFrom(request.query.timeZone);
    if (!timeZone) return reply.code(400).send({ error: "Unknown time zone" });
    return await getLearningStats(db, request.userId, { mode: await getLearningMode(db, request.userId), timeZone });
  });

  app.get("/api/jlpt", async (request) => await getJlptStats(db, request.userId, await getLearningMode(db, request.userId)));

  /** Alle Wörter einer Stufe, die in den Medien vorkommen */
  app.get<{ Params: { level: string } }>("/api/jlpt/:level/vocabulary", async (request, reply) => {
    if (!/^[1-6]$/.test(request.params.level)) return reply.code(404).send({ error: "Unknown level" });
    const mode = await getLearningMode(db, request.userId);
    return { mode, items: await getJlptVocabulary(db, request.userId, mode, Number(request.params.level)) };
  });

  /** Sätze mit einem Wort (Grundform) aus allen Medien */
  app.get<{ Params: { id: string } }>("/api/words/:id/places", async (request, reply) => {
    const id = toId(request.params.id);
    return id ? await listPlaces(db, request.userId, id) : reply.code(400).send({ error: "Invalid request" });
  });

  /** Eine zufällige Videostelle zum Wort aus dem, was der Nutzer lernt, mit `previous` (Untertitelzeile) möglichst eine andere als zuletzt. */
  app.get<{ Params: { id: string }; Querystring: { previous?: string } }>("/api/words/:id/scene", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id) return reply.code(400).send({ error: "Invalid request" });
    const previous = toId(request.query.previous ?? "") ?? undefined;
    return (await findScene(db, id, { previous, userId: request.userId })) ?? reply.code(404).send({ error: "No video for this word" });
  });

  /** Ein Kanji mit Lesungen, Bedeutungen, Strichfolge und den eigenen Wörtern damit, nur beim Japanischlernen */
  app.get<{ Params: { character: string } }>("/api/kanji/:character", async (request, reply) => {
    const { character } = request.params;
    if (!isKanji(character)) return reply.code(400).send({ error: "This is not a single kanji" });
    if ((await getLearningLanguage(db, request.userId)) !== "ja") return reply.code(404).send({ error: "Kanji are only available when you learn Japanese" });
    return await getKanji(db, request.userId, character, {
      mode: await getLearningMode(db, request.userId),
      native: await getNativeLanguage(db, request.userId),
      kanjidic: deps.dictionaryService?.kanjidic ?? null,
      dictionary: deps.dictionary,
    });
  });

  app.get("/api/progress", async (request) => {
    const mode = await getLearningMode(db, request.userId);
    return { mode, ...(await getOverallProgress(db, request.userId, mode)), words: await getKnownWords(db, request.userId, mode) };
  });

  app.get<{ Params: { id: string } }>("/api/media-units/:id", async (request, reply) => {
    const id = toId(request.params.id);
    const unit = id && (await getMediaUnit(db, id, request.userId));
    if (!unit) return reply.code(404).send({ error: "Episode not found" });
    const progress = (await getProgress(db, request.userId, await getLearningMode(db, request.userId), "unit", unit.id)).get(unit.id);
    return {
      ...unit,
      progress: progress ?? emptyProgress(),
      studying: studyingUnit(await listStudies(db, request.userId), unit),
      /** Dieser Nutzer kann die ganze Folge hier schauen */
      watchable: Boolean(unit.jellyfinItemId && deps.jellyfinSession && (await hasPermission(db, request.userId, "watchVideos"))),
    };
  });

  /** Alle Untertitelzeilen einer Folge mit Lesungen, für den Player. Die Wörter dazu liefert /api/subtitles/:id/words. */
  app.get<{ Params: { id: string } }>("/api/media-units/:id/lines", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !(await getMediaUnit(db, id, request.userId))) return reply.code(404).send({ error: "Episode not found" });
    return await withFurigana(request.userId, await getLines(db, id));
  });

  app.delete<{ Params: { id: string } }>("/api/media-units/:id", { onRequest: requireAdmin }, async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !(await deleteMediaUnit(db, id))) return reply.code(404).send({ error: "Episode not found" });
    return reply.code(204).send();
  });

  /** Andere Untertiteldatei für eine Episode. Aus Jellyfin und dem Netz: /api/jellyfin/import */
  app.put<{ Params: { id: string } }>("/api/media-units/:id/subtitles", { onRequest: requireAdmin }, async (request, reply) => {
    const file = await request.file();
    if (!file) return reply.code(400).send({ error: "No file uploaded" });
    const id = toId(request.params.id);
    const unit = id && (await getMediaUnit(db, id));
    if (!unit) return reply.code(404).send({ error: "Episode not found" });
    if (unit.type === BOOK_UNIT) return reply.code(400).send({ error: "Books have no subtitles" });
    try {
      const content = decodeSubtitleFile(await file.toBuffer(), unit.mediaLanguage);
      const result = await importWith(unit.mediaLanguage, ({ tokenizer, dictionary }) => replaceSubtitles(db, tokenizer, dictionary, unit.id, content));
      return result || reply.code(404).send({ error: "Episode not found" });
    } catch (error) {
      if (error instanceof WrongLanguageError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  // --- Vokabeln --------------------------------------------------------

  app.get<{
    Params: { id: string };
    Querystring: { mode?: string; functionWords?: string };
  }>("/api/media-units/:id/vocabulary", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !(await getMediaUnit(db, id, request.userId))) return reply.code(404).send({ error: "Episode not found" });

    const mode = isMode(request.query.mode) ? request.query.mode : (await getLearningMode(db, request.userId));
    const items = await getEpisodeVocabulary(db, id, {
      mode,
      userId: request.userId,
      language: await getNativeLanguage(db, request.userId),
      includeFunctionWords: request.query.functionWords === "true",
    });
    return { mode, items };
  });

  /** Wie viel vom Gesprochenen man versteht und welche Wörter vor dem Schauen am meisten bringen */
  app.get<{ Params: { id: string } }>("/api/media-units/:id/comprehension", async (request, reply) => {
    const id = toId(request.params.id);
    if (!id || !(await getMediaUnit(db, id, request.userId))) return reply.code(404).send({ error: "Episode not found" });
    return await getComprehension(db, request.userId, await getLearningMode(db, request.userId), id);
  });

  app.get<{ Params: { id: string; kind: string; itemId: string } }>(
    "/api/media-units/:id/vocabulary/:kind/:itemId/occurrences",
    async (request, reply) => {
      const id = toId(request.params.id);
      const itemId = toId(request.params.itemId);
      const { kind } = request.params;
      if (!id || !itemId || !isMode(kind)) return reply.code(400).send({ error: "Invalid request" });
      if (!(await getMediaUnit(db, id, request.userId))) return reply.code(404).send({ error: "Episode not found" });
      return await getOccurrences(db, id, kind, itemId);
    },
  );

  app.get<{ Params: { id: string }; Querystring: { before?: string; after?: string } }>(
    "/api/subtitles/:id/context",
    async (request, reply) => {
      const id = toId(request.params.id);
      const before = Math.min(Number(request.query.before ?? 5), 60) * 1000;
      const after = Math.min(Number(request.query.after ?? 5), 60) * 1000;
      const context = id && (await canSeeSubtitle(db, request.userId, id)) && (await getSubtitleContext(db, id, before, after));
      if (!context) return reply.code(404).send({ error: "Subtitle not found" });
      return context;
    },
  );

  app.put<{ Params: { kind: string; itemId: string }; Body: { status?: string } }>(
    "/api/progress/:kind/:itemId",
    async (request, reply) => {
      const itemId = toId(request.params.itemId);
      const { kind } = request.params;
      const status = request.body?.status;
      if (!itemId || !isMode(kind) || !isStatus(status)) {
        return reply.code(400).send({ error: `status must be one of ${progressStatuses.join(", ")}` });
      }
      if (status === "learning" && !(await isLearnable(db, kind, itemId, request.userId))) {
        return reply.code(422).send({ error: "This word has no meaning or was removed, so it cannot be learned" });
      }
      return { kind, id: itemId, status, stage: await setProgress(db, request.userId, kind, itemId, status) };
    },
  );

  registerListRoutes(app, { db, toolsFor });

  // --- Import ----------------------------------------------------------

  app.post("/api/import", { onRequest: requireAdmin }, async (request, reply) => {
    const { tmdb } = deps;
    const file = await request.file();
    if (!file) return reply.code(400).send({ error: "No file uploaded" });

    const data = await file.toBuffer();
    const field = (name: string) => {
      const value = file.fields[name];
      return value && !Array.isArray(value) && value.type === "field" ? String(value.value) : undefined;
    };

    const title = field("title")?.trim();
    if (!title) return reply.code(400).send({ error: "Title is missing" });

    const type = field("type") || "anime";
    if (type === BOOK) return reply.code(400).send({ error: "Books are imported from EPUB and MOBI files" });

    const language = toLearningLanguage(field("language") || (await getLearningLanguage(db, request.userId)));
    if (!language) return reply.code(400).send({ error: "Unknown language" });

    const libraryId = await requireLibrary(db, field("libraryId"));
    const season = optionalNumber(field("season"));
    const number = optionalNumber(field("episode"));

    try {
      const result = await importWith(language, ({ tokenizer, dictionary }) => importSubtitles(db, tokenizer, dictionary, {
        content: decodeSubtitleFile(data, language),
        media: { title, type, libraryId },
        unit: {
          type: number === null ? "movie" : "episode",
          season,
          number,
          title: field("unitTitle")?.trim() || null,
        },
        replace: field("replace") === "true",
      }));
      // Poster im Hintergrund von TMDB holen, falls noch keins da ist, danach die Altersfreigabe zum selben Eintrag
      const entry = await getMedia(db, result.mediaId);
      if (tmdb && entry) {
        (entry.artwork.posterUrl ? Promise.resolve(false) : refreshTmdbArtwork(db, tmdb, entry.id))
          .catch((error) => request.log.warn({ error }, "Loading TMDB images failed"))
          .then(() => rateNewTitle(entry.id))
          .catch((error) => request.log.warn({ error }, "Loading the age rating failed"));
      }
      return reply.code(201).send(result);
    } catch (error) {
      if (error instanceof ImportConflictError) {
        return reply.code(409).send({ error: error.message, mediaUnitId: error.mediaUnitId });
      }
      if (error instanceof WrongLanguageError) return reply.code(422).send({ error: error.message });
      throw error;
    }
  });

  registerBookRoutes(app, {
    db,
    importWith,
    get bookorbit() {
      return deps.bookorbit ?? null;
    },
    requireAdmin,
  });

  // --- Backup und Anki -------------------------------------------------

  registerBackupRoutes(app, {
    db,
    toolsFor,
    activeLanguages,
    get jellyfin() {
      return deps.jellyfin ?? null;
    },
    get jellyfinSession() {
      return deps.jellyfinSession ?? null;
    },
  });

  // --- Jellyfin -------------------------------------------------------

  await registerJellyfinRoutes(app, {
    db,
    importWith,
    requireAdmin,
    rateNewTitle,
    get jellyfin() {
      return deps.jellyfin ?? null;
    },
    get jellyfinSession() {
      return deps.jellyfinSession ?? null;
    },
    get subtitleProviders() {
      return deps.subtitleProviders ?? [];
    },
    get sceneSettings() {
      return deps.settings?.values ?? DEFAULT_SCENE_SETTINGS;
    },
  });

  const autoImport = createAutoImport({
    db,
    importWith,
    words,
    get mode() {
      return deps.settings?.values.autoImport ?? "off";
    },
    get selected() {
      return deps.settings?.values.autoImportSeries ?? null;
    },
    get activeLanguages() {
      return activeLanguages();
    },
    get jellyfin() {
      return deps.jellyfin ?? null;
    },
    get jellyfinSession() {
      return deps.jellyfinSession ?? null;
    },
    get subtitleProviders() {
      return deps.subtitleProviders ?? [];
    },
    get deepl() {
      return deps.deepl ?? null;
    },
    onError: (error) => app.log.warn({ err: error }, "Automatic import failed"),
  });

  app.addHook("onReady", async () => {
    await words.resume();
    autoImport.start();
    // Kommt keine Antwort der KI, sollen die Wörter nicht ewig warten
    const release = () => processWaiting({ before: Date.now() - AI_WAIT_MS }).catch((error) => app.log.warn({ err: error }, "Releasing words failed"));
    await release();
    releaseTimer = setInterval(release, 60 * 60_000);
    releaseTimer.unref();
  });
  let releaseTimer: ReturnType<typeof setInterval> | undefined;
  // Zusammen: Der Import wartet vielleicht gerade auf die Wörter
  app.addHook("onClose", async () => {
    clearInterval(releaseTimer);
    await Promise.all([autoImport.close(), words.close()]);
  });

  // --- Administration -------------------------------------------------

  registerAdminRoutes(app, {
    db,
    auth,
    translator,
    words,
    processWaiting,
    processNew,
    autoImport,
    get deepl() {
      return deps.deepl ?? null;
    },
    settings: deps.settings ?? null,
    ratingSources,
    dictionaryService: deps.dictionaryService,
    toolsFor,
  });

  // --- API-Token ------------------------------------------------------

  registerApiTokenRoutes(app, { db });

  // --- Erinnerungen ---------------------------------------------------

  registerPushRoutes(app, { db, push: deps.push ?? createPushSender(db) });

  // --- Frontend --------------------------------------------------------

  if (deps.staticDir && existsSync(deps.staticDir)) {
    await app.register(fastifyStatic, { root: deps.staticDir });
    // Single-Page-App: unbekannte Pfade außerhalb von /api liefern index.html
    app.setNotFoundHandler((request, reply) => {
      const path = request.url.split("?")[0];
      // API-Aufrufe und fehlende Dateien (z. B. alte Assets) bekommen ein echtes 404
      if (path.startsWith("/api/") || /\.[a-z0-9]+$/i.test(path)) {
        return reply.code(404).send({ error: "Not found" });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
