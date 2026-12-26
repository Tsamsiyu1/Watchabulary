import type { LearningLanguage, NativeLanguage } from "../languages";
import { serverText, t, type MessageKey } from "../i18n";

export type LearningMode = "form" | "lemma";
export type ProgressStatus = "new" | "learning" | "known" | "ignored";

/** Lernfortschritt (global: ein gelerntes Wort zählt überall, wo es vorkommt). */
/**
 * Lernstufe eines Wortes: planned = ausgewählt, noch nie abgefragt („In progress“), learning = schon abgefragt
 * („Currently learning“), learned = von Hand markiert (Status "known") oder
 * im Trainer erst in Monaten wieder dran
 */
export type Stage = "new" | "planned" | "learning" | "learned" | "ignored";

export interface VocabularyProgress {
  total: number;
  learned: number;
  learning: number;
  planned: number;
  ignored: number;
  new: number;
  percent: number;
}

/** Je Abschnitt des Balkens, wie viele Wörter dort auf dieser Stufe sind: "0" bis "z", "-" = nichts Lernbares */
export interface WordPositions {
  learned: string;
  learning: string;
  planned: string;
}

export interface MediaPositions {
  /** Alle Folgen hintereinander */
  media: WordPositions;
  /** Nach ID der Folge */
  units: Record<number, WordPositions>;
}

export interface MediaUnit {
  id: number;
  mediaId: number;
  season: number | null;
  number: number | null;
  title: string | null;
  type: string;
  subtitleCount: number;
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
  artwork: { thumbUrl: string | null; seasonPosterUrl: string | null };
  progress?: VocabularyProgress;
  /** Wodurch die Folge gelernt wird, null = gar nicht */
  studying: "series" | "season" | "episode" | null;
}

/** Was gelernt werden soll: Serie oder Film, mit season nur eine Staffel (null = Folgen ohne Staffel), oder eine Folge */
export type StudyTarget = { mediaId: number; season?: number | null; mediaUnitId?: undefined } | { mediaUnitId: number };

/** Eine Bibliothek. `name` ist leer, solange eine mitgelieferte nicht umbenannt ist, siehe libraries.ts. */
export interface LibraryRef {
  id: number;
  name: string | null;
  /** Art von Titeln, für die sie vorgeschlagen wird, z. B. "anime", leer bei selbst angelegten */
  type: string | null;
}

export interface AdminLibrary extends LibraryRef {
  titles: number;
}

export interface Media {
  /** Ganz oder zum Teil unter dem, was gelernt wird */
  studying: "all" | "some" | null;
  id: number;
  title: string;
  /** z. B. "anime", "series", "movie", "book" */
  type: string;
  library: LibraryRef | null;
  language: LearningLanguage;
  /** Nur bei Büchern */
  author: string | null;
  artwork: { posterUrl: string | null; backdropUrl: string | null };
  tmdbType: string | null;
  tmdbId: number | null;
  progress: VocabularyProgress;
  units: (MediaUnit & { progress: VocabularyProgress })[];
}

/** Wie die Bibliothek ihre Titel bekommt */
export interface LibraryMedia extends Media {
  /** Wann der Titel oder zuletzt eine Folge davon dazukam (ISO-Zeit) */
  addedAt: string;
}

export interface VocabularyItem {
  kind: LearningMode;
  id: number;
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  grammar: string | null;
  meanings: string[];
  /** Nur bei gebeugten Formen: Bedeutungen der Grundform */
  baseMeanings: string[];
  forms: string[];
  occurrenceCount: number;
  firstStartTime: number;
  firstSubtitleId: number;
  status: ProgressStatus;
  stage: Stage;
  /** Stufe nach JLPT (5 = N5 … 1 = N1) oder bei Englisch CEFR (6 = A1 … 1 = C2) */
  jlpt: number | null;
}

/** Wort, das vor dem Schauen einer Folge viel bringt */
export type PreparationWord = Pick<
  VocabularyItem,
  "kind" | "id" | "text" | "baseForm" | "reading" | "meanings" | "occurrenceCount" | "stage" | "jlpt"
>;

/** Wie viel vom Gesprochenen einer Folge man versteht, jede Wiederholung eines Worts zählt */
export interface Comprehension {
  total: number;
  understood: number;
  percent: number;
  /** Anteil, wenn man `words` auch noch kann */
  percentWithWords: number;
  words: PreparationWord[];
}

/** Folge oder Kapitel mit dem Anteil, den man schon versteht */
export interface RankedUnit extends Pick<MediaUnit, "id" | "season" | "number" | "title" | "type">, Pick<Comprehension, "total" | "understood" | "percent"> {}

/** Serie, Film oder Buch, alle Folgen zusammen */
export interface RankedMedia extends Pick<Media, "id" | "title" | "type" | "author" | "artwork">, Pick<Comprehension, "total" | "understood" | "percent"> {
  /** In der Reihenfolge der Serie */
  units: RankedUnit[];
}

/** Wort in der Liste einer JLPT-Stufe, über alle Medien gezählt */
export interface JlptVocabularyItem extends Omit<VocabularyItem, "firstStartTime" | "firstSubtitleId"> {
  lemmaId: number;
  /** Mindestens eine Stelle lässt sich als Video abspielen */
  hasScene: boolean;
}

/** Ein Kanji mit den eigenen Wörtern, in denen es vorkommt */
export interface KanjiDetails {
  character: string;
  meanings: string[];
  /** Ein Punkt trennt die Okurigana ab: た.べる */
  on: string[];
  kun: string[];
  strokeCount: number | null;
  /** 1 bis 6 Grundschule, 8 übrige Jōyō-Kanji, 9 und 10 Kanji für Namen */
  grade: number | null;
  frequency: number | null;
  /** Das Kanji allein als Wort */
  word: { reading: string | null; meanings: string[] } | null;
  /** Striche in Schreibreihenfolge als SVG-Pfade, 109 × 109 */
  strokes: string[] | null;
  words: JlptVocabularyItem[];
  /** false, solange Lesungen und Bedeutungen noch nicht geladen sind */
  installed: boolean;
}

/** Folge, aus der ein Wort einer Vokabelliste stammt */
export interface WordSource {
  title: string;
  season: number | null;
  episode: number | null;
}

/** Wort in einer eigenen Vokabelliste */
export interface ListVocabularyItem extends JlptVocabularyItem {
  listWordId: number;
  /** Die Liste gibt selbst Bedeutungen an, statt die aus dem Wörterbuch zu nehmen */
  ownMeanings: boolean;
  note: string;
  source: WordSource | null;
}

export interface ListDetails {
  name: string;
  description: string;
  author: string;
}

export interface VocabularyListSummary extends ListDetails {
  id: number;
  words: number;
  learned: number;
  learning: number;
  planned: number;
}

export interface AddToListResult {
  added: number;
  /** Schon in der Liste oder kein Wort der Lernsprache */
  skipped: number;
}

export interface OverallProgress extends VocabularyProgress {
  mode: LearningMode;
  /** Wörter insgesamt (Grundformen): gekannt und im Trainer angefangen */
  words: { known: number; started: number };
}

export interface JlptLevelStats {
  level: number;
  listTotal: number;
  inMedia: number;
  learned: number;
  learning: number;
  planned: number;
}

/** Lernstatistik. Ein Lerntag beginnt um 4 Uhr morgens, siehe learningDayStart */
export interface LearningStats {
  streak: {
    /** Lerntage in Folge, auch wenn heute noch nichts gelernt wurde */
    current: number;
    longest: number;
    today: boolean;
  };
  daysLearned: number;
  totalReviews: number;
  /** Ältester Tag zuerst, der letzte ist heute */
  history: { date: string; reviews: number; newWords: number; remembered: number }[];
  /** Ab heute, ohne neue Wörter */
  forecast: { date: string; learned: number; learning: number }[];
}

export interface LevelCoverage {
  level: number;
  listTotal: number;
  inMedia: number;
  learned: number;
}

/** Zahlen über alle Nutzer für den Adminbereich. Wörter sind Grundformen ohne Partikel und Ähnliches. */
export interface ServerStats {
  vocabulary: { words: number; forms: number; withoutMeaning: number; learned: number; learning: number };
  library: { lines: number; libraries: (LibraryRef & { titles: number; episodes: number; chapters: number })[] };
  /** `learned`: von mindestens einem Nutzer */
  jlpt: LevelCoverage[];
  cefr: LevelCoverage[];
  learning: {
    users: number;
    activeLast7Days: number;
    activeLast30Days: number;
    totalReviews: number;
    history: (LearningStats["history"][number] & { learners: number })[];
  };
}

export interface Occurrence {
  subtitleId: number;
  startTime: number;
  endTime: number;
  text: string;
  surface: string;
  positionStart: number;
  positionEnd: number;
}

export interface ContextLine {
  id: number;
  startTime: number;
  endTime: number;
  text: string;
}

/** Einzelne Serie, zusätzlich mit Fortschritt je Staffel */
export interface MediaDetails extends Media {
  seasons: { season: number | null; progress: VocabularyProgress; studying: "series" | "season" | null }[];
}

export interface ImportResult {
  mediaId: number;
  mediaUnitId: number;
  subtitleCount: number;
  occurrenceCount: number;
  newLemmaCount: number;
  formCount: number;
}

export interface BookImportResult {
  mediaId: number;
  title: string;
  chapterCount: number;
  sentenceCount: number;
  newLemmaCount: number;
}

/** Buch in BookOrbit, das sich importieren lässt */
export interface BookOrbitBook {
  id: number;
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: string | null;
  hasCover: boolean;
  /** EPUB- und MOBI-Dateien, leer = nichts zum Importieren */
  files: { id: number; format: string; sizeBytes: number | null }[];
  /** Schon importiert? */
  mediaId: number | null;
}

export type Rating = "again" | "hard" | "good" | "easy";

export interface ReviewCounts {
  new: number;
  /** Weitere neue Karten, die erst an den nächsten Tagen drankommen */
  newLater: number;
  learning: number;
  /** Lernkarten, die gleich wiederkommen und sich vorziehen lassen */
  learningSoon: number;
  review: number;
  /** Fertig geübte Wörter für eine Prüfung, 0, solange es zu wenige sind */
  exam: number;
  /** Fertig geübte Wörter, die sich auffrischen lassen, obwohl sie nicht fällig sind */
  brushUp: number;
  nextDueAt: string | null;
  /** Uhrzeit des Servers */
  now: string;
}

/** Lesung über einem Textstück mit Kanji */
export interface FuriganaPart {
  start: number;
  end: number;
  reading: string;
}

export interface ReviewExample {
  mediaUnitId: number;
  /** "episode", "movie" oder "chapter" */
  unitType: string;
  source: string;
  subtitleId: number;
  /** Millisekunden, bei Büchern die Nummer des Satzes */
  startTime: number;
  text: string;
  positionStart: number;
  positionEnd: number;
  endTime: number;
  jellyfinItemId: string | null;
  jellyfinMediaSourceId: string | null;
  furigana: FuriganaPart[];
}

/** Ergebnis im Lückentext. form: das richtige Wort in einer anderen Form */
export interface TypedResult {
  result: "correct" | "form" | "wrong";
  /** Was in der Lücke steht */
  answer: string;
  reading: string | null;
}

export interface ReviewCard {
  progressId: number;
  kind: LearningMode;
  state: "new" | "learning" | "review" | "relearning";
  text: string;
  baseForm: string;
  reading: string | null;
  pos: string;
  grammar: string | null;
  meanings: string[];
  /** Nur bei gebeugten Formen: Bedeutungen der Grundform */
  baseMeanings: string[];
  jlpt: number | null;
  /** Eigene Bedeutungen und Notizen aus den Vokabellisten des Nutzers */
  listNotes: { list: string; meanings: string[]; note: string }[];
  examples: ReviewExample[];
  /** Stellen mit Video, zwischen denen man auf der Karte wechseln kann */
  sceneCount: number;
  intervals: Record<Rating, string>;
}

/** Lernmethoden. gap: Lückentext zum Tippen, choice: Multiple Choice, listenWord und listenSentence: Hörverständnis nur mit Ton, watchWord und watchSentence: mit Video */
export type ExamTaskType = "gap" | "choice" | "listenWord" | "listenSentence" | "watchWord" | "watchSentence";

/**
 * Aufgabe der Prüfung. gap: das fehlende Wort tippen, meaning: seine Bedeutung wählen, word: das fehlende Wort wählen,
 * listenWord: die Szene hören und das fehlende Wort tippen, listenSentence: den Satz nur hören und seine Bedeutung wählen,
 * watchWord und watchSentence: dasselbe mit Bild
 */
export interface ExamTask {
  kind: "gap" | "meaning" | "word" | "listenWord" | "listenSentence" | "watchWord" | "watchSentence";
  card: ReviewCard;
  options: { text: string; reading: string | null }[];
  /** Welche Auswahl stimmt */
  answer: number;
}

export type NewCardOrder = "appearance" | "easy" | "common";

export type Theme = "system" | "light" | "dark" | "custom";
/** Eigene Farben als #rrggbb */
export interface ThemeColors {
  background: string;
  accent: string;
}

/** Neues Wort mit seinen Aufgaben nach dem Kennenlernen */
export interface NewWord {
  card: ReviewCard;
  tasks: Omit<ExamTask, "card">[];
}

export interface Settings {
  /** null, solange noch nichts gewählt ist */
  nativeLanguage: NativeLanguage | null;
  learningLanguage: LearningLanguage | null;
  /** Vom Admin freigegebene Lernsprachen */
  activeLanguages: LearningLanguage[];
  /** Davon die, in denen es schon etwas zu lernen gibt */
  availableLanguages: LearningLanguage[];
  learningMode: LearningMode;
  newCardsPerDay: number;
  /** Reihenfolge neuer Karten: wie in der Serie, einfache oder häufige zuerst */
  newCardOrder: NewCardOrder;
  /** Video im Trainer über die ganze Breite der Karte */
  largePlayer: boolean;
  theme: Theme;
  /** Zuletzt gewählte eigene Farben, auch wenn gerade ein anderer Style gilt */
  themeColors: ThemeColors | null;
  /** Balken zeigen, wo in der Folge die Wörter liegen */
  progressPositions: boolean;
  /** Lernmethoden in Prüfung, Auffrischen und Runden mit neuen Wörtern, mindestens eine */
  examTasks: ExamTaskType[];
  /** Neue Wörter in Runden mit wechselnden Aufgaben statt als einzelne Karten */
  newWordRounds: boolean;
  /** false: Einstellungen und Tutorial nach der ersten Anmeldung stehen noch aus */
  setupDone: boolean;
}

/** merge: je Wort gilt der neuere Stand, replace: der bisherige Lernstand wird verworfen */
export type RestoreMode = "merge" | "replace";

export interface RestoreResult {
  restored: number;
  /** Seit dem Backup weitergelernt, unverändert */
  kept: number;
  /** Wörter, die dieser Server nicht kennt */
  skipped: number;
  reviews: number;
  /** Gelernte Titel, die hier nicht importiert sind */
  missingMedia: string[];
  /** Vokabellisten, die neu sind oder Wörter dazubekommen haben */
  lists: number;
}

/** notNew und invalid gibt es nur bei Antworten einer KI */
export type WordSkipReason = "unknown" | "changed" | "places" | "notNew" | "invalid";

export interface WordImportChange {
  baseForm: string;
  action: "change" | "remove" | "restore" | "reassign";
  reading: { before: string | null; after: string | null } | null;
  meanings: { before: string[]; after: string[] } | null;
  /** Nur bei "reassign": das richtige Wort und wie viele Stellen es bekommt */
  target: string | null;
  places: number;
  note: string | null;
}

/** Was ein Import von Wörtern ändert, mit `applied: false` nur die Vorschau */
export interface WordImportResult {
  applied: boolean;
  changed: number;
  removed: number;
  restored: number;
  moved: number;
  unchanged: number;
  /** So viele Wörter haben auf eine KI gewartet und sind damit geprüft, auch unveränderte */
  answered: number;
  skipped: Partial<Record<WordSkipReason, number>>;
  /** Höchstens die ersten 200 */
  changes: WordImportChange[];
  skippedWords: { baseForm: string; reason: WordSkipReason }[];
}

/** Neue Wörter, die auf die Antwort einer KI warten */
export interface AiWordStatus {
  language: LearningLanguage;
  words: number;
  /** So viele davon sind vorhandene Wörter, die zum Prüfen ausgewählt wurden */
  chosen: number;
  /** Folgen und Kapitel, in denen sie vorkommen */
  units: number[];
  /** Ab dann geht es mit den neuen Wörtern ohne KI weiter (ISO 8601), null = keine neuen dabei */
  until: string | null;
}

/** all: alles im Trainer, started: nur schon abgefragte Wörter */
export type AnkiWords = "all" | "started";

/** Anki-Export mit Ton und Bild, läuft auf dem Server im Hintergrund */
export interface AnkiMediaExport {
  state: "running" | "done" | "failed";
  /** Szenen */
  done: number;
  total: number;
  /** Szenen, zu denen Jellyfin nichts geliefert hat */
  missing: number;
  words: number;
  withoutVideo: number;
  bytes: number;
  error: string | null;
}

/** Vom Admin änderbare Einstellungen, "locked" = per Umgebungsvariable gesetzt */
export interface ServerSettings {
  allowRegistration: boolean;
  activeLanguages: LearningLanguage[];
  jellyfinUrl: string | null;
  jellyfinApiKeySet: boolean;
  /** Konto einer Anmeldung von früher, die ein API-Schlüssel ablösen soll */
  jellyfinAccount: string | null;
  autoImport: AutoImportMode;
  autoImportSeries: number[] | null;
  /** Neue Wörter aus Importen warten auf eine KI */
  aiWords: boolean;
  tmdbConfigured: boolean;
  tmdbLanguage: string;
  jimakuConfigured: boolean;
  openSubtitlesConfigured: boolean;
  openSubtitlesUsername: string | null;
  openSubtitlesPasswordSet: boolean;
  deeplConfigured: boolean;
  bookorbitUrl: string | null;
  bookorbitConfigured: boolean;
  oidcConfigured: boolean;
  oidcIssuer: string | null;
  oidcClientId: string | null;
  oidcClientSecretSet: boolean;
  oidcName: string;
  oidcAllowSignUp: boolean;
  /** Adresse, unter der Nutzer die App aufrufen */
  publicUrl: string | null;
  videoQuality: VideoQuality;
  /** Sekunden, die eine Szene vor und nach ihrer Untertitelzeile läuft */
  sceneLeadIn: number;
  sceneLeadOut: number;
  /** Nicht nur Admins dürfen ganze Folgen und Filme schauen */
  locked: string[];
}

/** Neue Folgen aus Jellyfin: gar nicht, nur mit vorhandenen Untertiteln oder auch mit welchen aus dem Netz */
export type AutoImportMode = "off" | "tracks" | "online";

export interface AutoImportStatus {
  mode: AutoImportMode;
  /** Neue Serien sind von selbst dabei */
  allSeries: boolean;
  series: { id: number; title: string; language: LearningLanguage; enabled: boolean }[];
  running: boolean;
  checkedAt: string | null;
  error: string | null;
  /** Neue Folgen, für die es noch keine Untertitel gibt */
  waiting: { mediaId: number; title: string; season: number | null; number: number; name: string; reason: string; nextTry: string }[];
  /** Neue Wörter warten, weil das DeepL-Kontingent knapp ist */
  wordsHeldBack: boolean;
}

export type VideoQuality = "480p" | "720p" | "1080p" | "original";

export type WordFilter = "attention" | "all" | "removed";

/** Grundform in der Wörterverwaltung */
export interface AdminWord {
  id: number;
  baseForm: string;
  reading: string | null;
  pos: string;
  meanings: string[];
  removed: boolean;
  occurrenceCount: number;
  /** Mindestens eine Stelle lässt sich als Video abspielen */
  hasScene: boolean;
  example: WordPlace | null;
  /** Von Nutzern auf der Lernkarte gemeldet, neueste zuerst */
  reports: { id: number; user: string; reason: ReportReason; note: string; createdAt: string; example: WordPlace | null }[];
}

/** Was an einem gemeldeten Wort nicht stimmt */
export type ReportReason = "word" | "meaning" | "reading" | "other";

/** Stelle eines Worts in einem Satz */
export interface WordPlace {
  occurrenceId: number;
  text: string;
  positionStart: number;
  positionEnd: number;
}

/** Was von einer Stelle aus geändert wird: Zeichen, die davor und danach dazukommen (negativ = wegfallen) */
export interface CorrectionStart {
  occurrenceId?: number;
  before: number;
  after: number;
  baseForm: string;
}

export interface Correction extends CorrectionStart {
  pos: string;
  /** Stellen, die bleiben, wie sie sind */
  skip: number[];
  /** Statt skip: nur diese */
  only?: number[];
  remember: boolean;
}

export type SourcedPlace = WordPlace & { source: string };
export interface CorrectionPreview {
  surface: string;
  /** Stellen, an denen dieselben Buchstaben stehen, und alle anderen. `total` zählt auch die nicht gezeigten. */
  matching: { total: number; places: SourcedPlace[] };
  other: { total: number; places: SourcedPlace[] };
  /** Wörter mit dieser Grundform, die es schon gibt */
  existing: { id: number; pos: string; reading: string | null; removed: boolean; meanings: string[]; occurrenceCount: number }[];
  suggestion: { pos: string | null; reading: string | null; meanings: string[] };
}

export interface WordPage {
  words: AdminWord[];
  total: number;
  counts: Record<WordFilter, number>;
}

/** Was ein Nutzer sehen darf. Einzelne Titel gehen vor Bibliothek und Altersfreigabe. */
export interface Access {
  /** IDs, null = alle */
  libraries: number[] | null;
  maxAge: number | null;
  /** Mit maxAge: auch Titel ohne Altersfreigabe */
  allowUnrated: boolean;
  titles: { mediaId: number; allowed: boolean }[];
  /** Ganze Folgen und Filme schauen, nicht nur Szenen */
  watchVideos: boolean;
  /** Anki-Export mit Ton und Bild */
  exportMedia: boolean;
}

export interface AdminTitle {
  id: number;
  title: string;
  library: LibraryRef | null;
  language: LearningLanguage;
  /** Alter in Jahren, null = unbekannt */
  ageRating: number | null;
  ageRatingSource: "manual" | "jellyfin" | "tmdb" | null;
}

export type LoginMethod = "password" | "oidc" | "jellyfin";

export interface AdminUser {
  id: number;
  username: string;
  displayName: string;
  isAdmin: boolean;
  createdAt: string;
  lastActiveAt: string | null;
  lastLoginAt: string | null;
  /** null: vor Version 0.7 angemeldet */
  lastLoginMethod: LoginMethod | null;
  access: Access & { visibleTitles: number };
  /** Wörter mit Lernstand */
  words: number;
  hasPassword: boolean;
  jellyfinLinked: boolean;
  oidcLinked: boolean;
}

/**
 * Beginn des Lerntags wie in Anki: 4 Uhr morgens Ortszeit.
 * Wer nach Mitternacht noch lernt, zählt zum Vortag.
 */
export function learningDayStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(4, 0, 0, 0);
  if (now < start) start.setDate(start.getDate() - 1);
  return start;
}

/** Worauf sich das Lernen beschränkt: Folge, Serie oder Staffel (null = Folgen ohne Staffel) */
export interface StudyScope {
  mediaUnitId?: number | null;
  mediaId?: number | null;
  season?: number | null;
  /** Wörter dieser JLPT-Stufe aus allen Serien, auch noch nicht aufgenommene */
  jlpt?: number | "all" | null;
  /** Wörter dieser Vokabelliste */
  list?: number | null;
  /** Mit mediaUnitId: nur die Wörter, die für diese Folge am meisten bringen */
  prepare?: boolean;
}

/** Nur ein Gerät, das Szenen abspielen kann, bekommt Aufgaben zum Hören */
const audioQuery = (audio: boolean) => (audio ? "&audio=true" : "");

const aheadQuery = (ahead?: string | null) => (ahead ? `&ahead=${encodeURIComponent(ahead)}` : "");

const reviewQuery = ({ mediaUnitId, mediaId, season, jlpt, prepare, list }: StudyScope = {}) => {
  const params = new URLSearchParams({ dayStart: learningDayStart().toISOString() });
  if (mediaUnitId) params.set("mediaUnitId", String(mediaUnitId));
  if (mediaId) params.set("mediaId", String(mediaId));
  if (mediaId && season !== undefined) params.set("season", String(season ?? "none"));
  if (jlpt) params.set("jlpt", String(jlpt));
  if (list) params.set("list", String(list));
  if (prepare) params.set("prepare", "true");
  return params.toString();
};

/** Welche Benachrichtigungen ein Gerät bekommt, Uhrzeiten wie "18:00" (backend/src/reminders/settings.ts) */
export interface ReminderSettings {
  daily: { on: boolean; time: string };
  evening: { on: boolean; time: string };
  threshold: { on: boolean; count: number };
  episodes: { on: boolean };
  snooze: { on: boolean; minutes: number };
  quiet: { on: boolean; from: string; until: string };
}

export interface Reminder {
  settings: ReminderSettings;
  /** z. B. "Europe/Berlin" */
  timeZone: string;
}

export interface DictionaryStatus {
  /** Je Lernsprache ein Wörterbuch, `words` sind die importierten Wörter */
  languages: Record<LearningLanguage, { installed: boolean; words: { total: number; withoutMeaning: number } }>;
  running: { step: string; percent: number } | null;
  error: string | null;
}

export interface JellyfinItem {
  id: string;
  name: string;
  type: "Series" | "Movie" | "Episode" | string;
  year: number | null;
  seriesName: string | null;
  season: number | null;
  episode: number | null;
  hasImage: boolean;
  /** Nur bei Folgen: schon importiert? */
  mediaUnitId?: number | null;
}

export interface JellyfinSubtitleTrack {
  index: number;
  language: string | null;
  title: string;
  codec: string;
  external: boolean;
  isDefault: boolean;
  textBased: boolean;
  /** In der gesuchten Sprache? null = Sprache nicht angegeben */
  inLanguage: boolean | null;
}

export interface JellyfinMediaSource {
  id: string;
  name: string;
  subtitles: JellyfinSubtitleTrack[];
  audioIndex: number | null;
}

/** Über Jellyfin im Netz gefundener Untertitel */
export interface RemoteSubtitle {
  id: string;
  name: string;
  title: string | null;
  provider: string;
  downloads: number | null;
  hashMatch: boolean;
  hearingImpaired: boolean;
  forced: boolean;
  machineTranslated: boolean;
}

export type SubtitleSource = "jellyfin" | "opensubtitles" | "jimaku";

export interface SubtitleSearchResult {
  results: RemoteSubtitle[];
  /** Untertitel-Plugins von Jellyfin, null wenn unbekannt oder unnötig */
  providers: string[] | null;
  /** false, wenn der API-Schlüssel der Quelle fehlt */
  configured: boolean;
}

export interface LineTranslation {
  sentence: string;
  /** Das Wort, wie es in diesem Satz gemeint ist. null, wenn es sich in der Übersetzung nicht zuordnen lässt */
  word: string | null;
  /** Wo es in der Übersetzung steht, von/bis */
  marks: [number, number][];
  /** Bedeutungen aus dem Wörterbuch, die dazu passen. null, wenn es nichts zu vergleichen gibt */
  fits: string[] | null;
}

/** Verbrauch bei DeepL in Zeichen */
export interface DeeplUsage {
  plan: "free" | "paid";
  used: number;
  /** null ohne Obergrenze */
  limit: number | null;
  /** Eigenes Limit des Schlüssels, falls gesetzt */
  key: { used: number; limit: number } | null;
  left: number | null;
  periodEnd: string | null;
}

/** Alle Wörter neu verarbeiten: Stand und geschätzter Verbrauch bei DeepL */
export interface ProcessingStatus {
  running: { step: string; percent: number } | null;
  error: string | null;
  /** Nach einem Fehler: wann es von selbst weitergeht */
  waiting: { until: string; words: number } | null;
  result: { found: number; left: number } | null;
  estimate: { words: number; characters: number } | null;
  usage: DeeplUsage | null;
}

/** Ein Satz mit dem Wort darin, im Original und übersetzt */
export interface TranslatedExample extends Pick<LineTranslation, "sentence" | "marks"> {
  word: string;
  text: string;
  positionStart: number;
  positionEnd: number;
}

/** Sätze, in denen eine Vokabel dasselbe heißt */
export interface SentenceMeaning {
  meaning: string;
  inDictionary: boolean;
  count: number;
  /** Höchstens zwei der Sätze */
  examples: TranslatedExample[];
}

/** Ein Wort im Satz der Lernkarte oder im Untertitel */
export interface SentenceWord {
  /** Was davon gelernt wird, je nach Lernmodus die Form oder die Grundform */
  kind: LearningMode;
  id: number;
  stage: Stage;
  /** UTF-16-Offsets im Satz */
  start: number;
  end: number;
  text: string;
  baseForm: string;
  reading: string | null;
  grammar: string | null;
  meanings: string[];
  /** Nur bei gebeugten Bedeutungen: die der Grundform */
  baseMeanings: string[];
  /** Partikel, Hilfsverben, Artikel usw. */
  functionWord: boolean;
}

/** Ein Satzmuster wie 〜てしまう im Satz der Lernkarte, erklärt in der eigenen Sprache */
export interface SentencePattern {
  id: string;
  label: string;
  /** Wie es im Satz steht */
  text: string;
  meaning: string;
  explanation: string;
}

/** Was der Player abspielen soll: ein Jellyfin-Video, optional nur eine Szene. */
export interface SceneRequest {
  itemId: string;
  mediaSourceId: string | null;
  title: string;
  /** Untertitelzeile der Szene. Leer = ganze Folge ab startTime, das dürfen nur Admins */
  subtitleId?: number;
  /** Millisekunden */
  startTime?: number;
  endTime?: number;
  /** Untertitelzeile, die unter dem Video steht */
  text?: string;
}

/** Vorbereitete Szene: ein kurzer Ausschnitt der Folge, Zeiten in Sekunden */
export interface PreparedScene {
  id: string;
  /** Stelle der Folge, an der der Ausschnitt beginnt */
  offset: number;
  /** Beginn und Ende der Szene im Ausschnitt */
  start: number;
  end: number;
}

/** Ganze Folge oder Film, bereit zum Schauen */
export interface PreparedEpisode {
  id: string;
  /** Sekunden */
  duration: number;
  /** Mehr gibt der Admin nicht frei */
  maxQuality: VideoQuality;
}

/** Untertitelzeile im Player */
export type SubtitleLine = ContextLine & Pick<ReviewExample, "furigana">;

/** Lädt die Liste als Datei herunter */
export const listExportUrl = (id: number) => `/api/lists/${id}/export`;

/** Fertiger Anki-Export mit Ton und Bild. Als Adresse, weil die Datei zu groß für den Speicher sein kann */
export const ankiMediaFileUrl = "/api/export/anki/media/file";

export const bookOrbitCoverUrl = (id: number) => `/api/bookorbit/books/${id}/cover`;

export const jellyfinImageUrl = (itemId: string) => `/api/jellyfin/items/${itemId}/image`;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Wird aufgerufen, wenn die Sitzung abgelaufen ist (401 außerhalb von /api/auth). */
let unauthorizedHandler: () => void = () => {};
export function onUnauthorized(handler: () => void) {
  unauthorizedHandler = handler;
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  if (response.ok) return response;
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith("/api/auth/")) unauthorizedHandler();
  throw new ApiError(body.error ? serverText(body.error) : t("Error {status}", { status: response.status }), response.status, body);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await send(path, init);
  return response.status === 204 ? (undefined as T) : ((await response.json().catch(() => ({}))) as T);
}

const download = async (path: string): Promise<Blob> => (await send(path)).blob();

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const studyPath = (target: StudyTarget) =>
  target.mediaUnitId !== undefined
    ? `/api/media-units/${target.mediaUnitId}/study`
    : `/api/media/${target.mediaId}/study${target.season === undefined ? "" : `?season=${target.season ?? "none"}`}`;

const scopeQuery = (scope?: StudyTarget | null): Record<string, string> => {
  if (!scope) return {};
  if (scope.mediaUnitId !== undefined) return { unit: String(scope.mediaUnitId) };
  return { media: String(scope.mediaId), ...(scope.season !== undefined && { season: String(scope.season ?? "none") }) };
};

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const timeZoneQuery = () => new URLSearchParams({ timeZone: timeZone() });

export const api = {
  learningStats: () =>
    request<LearningStats>(`/api/stats?${timeZoneQuery()}`),
  getSettings: () => request<Settings>("/api/settings"),
  prepareScene: (subtitleId: number) => request<PreparedScene>(`/api/jellyfin/scenes/${subtitleId}`, { method: "POST" }),
  /** Eine ganze Folge schauen, `quality` ist die Obergrenze dieses Geräts */
  prepareEpisode: (unitId: number, quality?: VideoQuality) =>
    request<PreparedEpisode>(`/api/media-units/${unitId}/playback`, json("POST", { quality })),
  getLines: (unitId: number) => request<SubtitleLine[]>(`/api/media-units/${unitId}/lines`),
  /** Jellyfin soll aufhören, das Video umzuwandeln */
  stopJellyfinPlayback: (id: string) => request<void>(`/api/jellyfin/playback/${id}`, { method: "DELETE", keepalive: true }),
  saveSettings: (settings: Partial<Settings>) => request<Settings>("/api/settings", json("PUT", settings)),

  pushKey: () => request<{ publicKey: string }>("/api/push"),
  /** Erinnerung auf dem Gerät mit dieser Push-Adresse, null = aus */
  getReminder: (endpoint: string) => request<{ reminder: Reminder | null }>("/api/push/device", json("POST", { endpoint })),
  saveReminder: (subscription: PushSubscription, reminder: Reminder) =>
    request<{ reminder: Reminder }>("/api/push/device", json("PUT", { ...subscription.toJSON(), ...reminder })),
  deleteReminder: (endpoint: string) => request<void>("/api/push/device", json("DELETE", { endpoint })),
  testReminder: (endpoint: string) => request<void>("/api/push/test", json("POST", { endpoint })),

  /** Persönliches API-Token, null = aus. Das Token selbst kommt nur beim Erzeugen. */
  getApiToken: () => request<{ token: { createdAt: string } | null }>("/api/token"),
  createApiToken: () => request<{ token: string; createdAt: string }>("/api/token", json("POST", { timeZone: timeZone() })),
  deleteApiToken: () => request<void>("/api/token", { method: "DELETE" }),

  serverSettings: () => request<ServerSettings>("/api/admin/settings"),
  saveServerSettings: (
    patch: Partial<Pick<ServerSettings, "allowRegistration" | "activeLanguages" | "jellyfinUrl" | "autoImport" | "autoImportSeries" | "aiWords" | "tmdbLanguage" | "openSubtitlesUsername" | "bookorbitUrl" | "oidcIssuer" | "oidcClientId" | "publicUrl" | "videoQuality" | "sceneLeadIn" | "sceneLeadOut">> & {
      oidcClientSecret?: string | null;
      oidcName?: string | null;
      oidcAllowSignUp?: boolean | null;
      jellyfinApiKey?: string | null;
      tmdbApiKey?: string | null;
      jimakuApiKey?: string | null;
      openSubtitlesApiKey?: string | null;
      openSubtitlesPassword?: string | null;
      deeplApiKey?: string | null;
      bookorbitApiKey?: string | null;
    },
  ) => request<ServerSettings>("/api/admin/settings", json("PUT", patch)),
  autoImport: () => request<AutoImportStatus>("/api/admin/auto-import"),
  checkAutoImport: () => request<AutoImportStatus>("/api/admin/auto-import/check", { method: "POST" }),
  deeplUsage: () => request<DeeplUsage>("/api/admin/deepl/usage"),
  /** Satz und Wort an dieser Stelle, übersetzt von DeepL */
  translateLine: (example: Pick<ReviewExample, "subtitleId" | "positionStart" | "positionEnd">) =>
    request<LineTranslation>(`/api/subtitles/${example.subtitleId}/translation?start=${example.positionStart}&end=${example.positionEnd}`),
  /** Was das Wort an dieser Stelle in den schon übersetzten Sätzen heißt */
  sentenceMeanings: (example: Pick<ReviewExample, "subtitleId" | "positionStart">) =>
    request<SentenceMeaning[]>(`/api/subtitles/${example.subtitleId}/meanings?start=${example.positionStart}`),
  /** Alle Wörter eines Satzes mit Bedeutungen in der eigenen Sprache */
  sentenceWords: (subtitleId: number) => request<SentenceWord[]>(`/api/subtitles/${subtitleId}/words`),
  sentenceGrammar: (subtitleId: number) => request<SentencePattern[]>(`/api/subtitles/${subtitleId}/grammar`),
  listUsers: () => request<AdminUser[]>("/api/admin/users"),
  createUser: (user: { username: string; password: string; isAdmin: boolean }) =>
    request<{ id: number }>("/api/admin/users", json("POST", user)),
  setUserAdmin: (id: number, isAdmin: boolean) => request<void>(`/api/admin/users/${id}`, json("PATCH", { isAdmin })),
  resetUserPassword: (id: number, newPassword: string) =>
    request<void>(`/api/admin/users/${id}/password`, json("POST", { newPassword })),
  serverStats: () => request<ServerStats>(`/api/admin/stats?${timeZoneQuery()}`),
  serverVersion: () => request<{ version: string; commit: string | null }>("/api/admin/version"),
  listWords: (language: LearningLanguage, filter: WordFilter, search = "", offset = 0) =>
    request<WordPage>(`/api/admin/words?${new URLSearchParams({ language, filter, search, offset: String(offset) })}`),
  updateWord: (id: number, change: { reading: string | null; meanings: string[] }) =>
    request<void>(`/api/admin/words/${id}`, json("PUT", change)),
  previewCorrection: (id: number, { occurrenceId, before, after, baseForm }: CorrectionStart) =>
    request<CorrectionPreview>(
      `/api/admin/words/${id}/correction?${new URLSearchParams({ before: String(before), after: String(after), baseForm, ...(occurrenceId ? { occurrenceId: String(occurrenceId) } : {}) })}`,
    ),
  /** Beide Wörter, wie sie danach sind. `word` ist null, wenn das falsche nirgends mehr vorkommt. */
  correctWord: (id: number, change: Correction & { reading: string | null; meanings: string[] }) =>
    request<{ moved: number; word: AdminWord | null; target: AdminWord }>(`/api/admin/words/${id}/correction`, json("POST", change)),
  dismissReports: (id: number) => request<void>(`/api/admin/words/${id}/reports`, { method: "DELETE" }),
  setWordsRemoved: (ids: number[], removed: boolean) =>
    request<{ changed: number }>("/api/admin/words", json("PATCH", { ids, removed })),
  /** Mit `scope` nur Wörter aus diesem Titel oder dieser Folge */
  aiWords: (scope?: StudyTarget | null) => request<AiWordStatus[]>(`/api/admin/words/ai?${new URLSearchParams(scopeQuery(scope))}`),
  /** Vorhandene Wörter zum Prüfen dazunehmen. Weg bleiben `checked` (hat eine KI schon geprüft) und mit `onlyMissing` `complete` (haben eine Bedeutung) */
  chooseAiWords: (language: LearningLanguage, scope: StudyTarget | null, onlyMissing: boolean) =>
    request<{ added: number; checked: number; complete: number }>("/api/admin/words/ai", json("POST", { language, onlyMissing, ...scopeQuery(scope) })),
  dropChosenAiWords: (language: LearningLanguage) => request<void>(`/api/admin/words/ai?language=${language}&chosen=true`, { method: "DELETE" }),
  /** Ohne `limit` alle */
  exportAiWords: (language: LearningLanguage, scope: StudyTarget | null, offset: number, limit?: number) =>
    download(`/api/admin/words/ai/export?${new URLSearchParams({ language, ...scopeQuery(scope), offset: String(offset), ...(limit ? { limit: String(limit) } : {}) })}`),
  importAiWords: (answer: string, apply: boolean) =>
    request<WordImportResult>("/api/admin/words/ai/import", json("POST", { answer, apply })),
  /** Wartende Wörter abhaken, die schon woanders geprüft wurden */
  markAiWordsChecked: (language: LearningLanguage, scope: StudyTarget | null) =>
    request<{ checked: number }>("/api/admin/words/ai/checked", json("POST", { language, ...scopeQuery(scope) })),
  releaseAiWords: (language: LearningLanguage) => request<void>(`/api/admin/words/ai?language=${language}`, { method: "DELETE" }),
  exportWords: (scope?: StudyTarget | null) => download(`/api/admin/words/export?${new URLSearchParams(scopeQuery(scope))}`),
  importWords: (file: File, apply: boolean) => {
    const form = new FormData();
    form.append("file", file);
    return request<WordImportResult>(`/api/admin/words/import${apply ? "?apply=true" : ""}`, { method: "POST", body: form });
  },
  lookupWord: (language: LearningLanguage, word: string, pos: string) =>
    request<{ reading: string | null; meanings: string[] }>(`/api/admin/words/lookup?${new URLSearchParams({ language, word, pos })}`),
  /** Vorschlag von DeepL, wird erst mit updateWord gespeichert */
  translateWord: (id: number) => request<{ meanings: string[]; examples: TranslatedExample[] }>(`/api/admin/words/${id}/translation`, { method: "POST" }),
  wordProcessing: (language: LearningLanguage) => request<ProcessingStatus>(`/api/admin/words/processing?language=${language}`),
  processWords: (language: LearningLanguage) => request<ProcessingStatus>("/api/admin/words/processing", json("POST", { language })),
  dictionaryStatus: () => request<DictionaryStatus>("/api/admin/dictionary"),
  installDictionary: (language: LearningLanguage) => request<DictionaryStatus>("/api/admin/dictionary/install", json("POST", { language })),
  setUserAccess: (id: number, access: Access) => request<void>(`/api/admin/users/${id}/access`, json("PUT", access)),
  defaultAccess: () => request<Access>("/api/admin/default-access"),
  saveDefaultAccess: (access: Access) => request<Access>("/api/admin/default-access", json("PUT", access)),
  listLibraries: () => request<AdminLibrary[]>("/api/admin/libraries"),
  createLibrary: (name: string) => request<LibraryRef>("/api/admin/libraries", json("POST", { name })),
  renameLibrary: (id: number, name: string) => request<void>(`/api/admin/libraries/${id}`, json("PUT", { name })),
  /** Titel darin kommen nach moveTo */
  deleteLibrary: (id: number, moveTo?: number) => request<void>(`/api/admin/libraries/${id}${moveTo ? `?moveTo=${moveTo}` : ""}`, { method: "DELETE" }),
  moveToLibrary: (id: number, mediaIds: number[]) => request<{ moved: number }>(`/api/admin/libraries/${id}/media`, json("POST", { mediaIds })),

  listTitles: () => request<AdminTitle[]>("/api/admin/titles"),
  /** null = wieder automatisch */
  setAgeRating: (id: number, ageRating: number | null) =>
    request<AdminTitle[]>(`/api/admin/titles/${id}/age-rating`, json("PUT", { ageRating })),
  refreshAgeRatings: () => request<{ changed: number; titles: AdminTitle[] }>("/api/admin/titles/age-ratings", { method: "POST" }),
  deleteUser: (id: number) => request<void>(`/api/admin/users/${id}`, { method: "DELETE" }),

  jellyfinLibrary: (search: string) =>
    request<JellyfinItem[]>(`/api/jellyfin/library?search=${encodeURIComponent(search)}`),
  jellyfinEpisodes: (seriesId: string, language: LearningLanguage) =>
    request<JellyfinItem[]>(`/api/jellyfin/series/${seriesId}/episodes?language=${language}`),
  /** Ohne Sprache gilt die Lernsprache */
  jellyfinSources: (itemId: string, language?: LearningLanguage) =>
    request<JellyfinMediaSource[]>(`/api/jellyfin/items/${itemId}/sources${language ? `?language=${language}` : ""}`),
  jellyfinSubtitleSearch: (itemId: string, source: SubtitleSource, language: LearningLanguage) =>
    request<SubtitleSearchResult>(`/api/jellyfin/items/${itemId}/subtitle-search?source=${source}&language=${language}`),
  jellyfinImport: (body: { itemId: string; mediaSourceId?: string; subtitleIndex?: number; remoteSubtitleId?: string; mediaUnitId?: number; replace?: boolean; language: LearningLanguage; libraryId?: number }) =>
    request<ImportResult>("/api/jellyfin/import", json("POST", body)),

  reviewCounts: (scope?: StudyScope) => request<ReviewCounts>(`/api/review/counts?${reviewQuery(scope)}`),
  /** ahead: Lernkarten vorziehen, die bis dahin dran waren (ReviewCounts.now) */
  nextReview: (scope?: StudyScope, ahead?: string | null) =>
    request<{ card: ReviewCard | null; counts: ReviewCounts }>(`/api/review/next?${reviewQuery(scope)}${aheadQuery(ahead)}`),
  /** Zufällige Videostelle zum Wort, möglichst nicht wieder `previous` (Untertitelzeile) */
  wordScene: (id: number, previous?: number) =>
    request<ReviewExample>(`/api/admin/words/${id}/scene${previous === undefined ? "" : `?previous=${previous}`}`),
  /** Heute noch so viele neue Karten über das Tageslimit hinaus */
  learnExtra: (count: number) => request<void>(`/api/review/extra?${reviewQuery()}`, json("POST", { count })),
  /** Beispielsatz der Karte, die voraussichtlich als nächste kommt */
  upcomingReview: (progressId: number, scope?: StudyScope, ahead?: string | null) =>
    request<{ example: ReviewExample | null }>(`/api/review/${progressId}/upcoming?${reviewQuery(scope)}${aheadQuery(ahead)}`),
  /** Eine andere Videostelle zum Wort der Karte, reihum nach `previous` (Untertitelzeile) */
  otherScene: (progressId: number, previous?: number, scope?: StudyScope) =>
    request<ReviewExample>(`/api/review/${progressId}/scene?${reviewQuery(scope)}${previous === undefined ? "" : `&previous=${previous}`}`),
  /** Dem Admin melden, dass mit dem Wort der Karte etwas nicht stimmt */
  reportWord: (progressId: number, reason: ReportReason, note: string, example?: ReviewExample) =>
    request<void>(`/api/review/${progressId}/report`, json("POST", { reason, note, subtitleId: example?.subtitleId, positionStart: example?.positionStart })),
  checkTyped: (progressId: number, text: string, example?: Pick<ReviewExample, "subtitleId" | "positionStart">) =>
    request<TypedResult>(`/api/review/${progressId}/typed`, json("POST", { text, subtitleId: example?.subtitleId, positionStart: example?.positionStart })),
  /** Die nächsten neuen Wörter für eine Runde (round.ts) */
  newWords: (scope: StudyScope, audio: boolean) => request<NewWord[]>(`/api/review/new-words?${reviewQuery(scope)}${audioQuery(audio)}`),
  exam: (scope: StudyScope, audio: boolean) => request<ExamTask[]>(`/api/exam?${reviewQuery(scope)}${audioQuery(audio)}`),
  finishExamWord: (progressId: number, passed: boolean) => request<void>(`/api/exam/${progressId}`, json("POST", { passed })),
  brushUp: (scope: StudyScope, audio: boolean) => request<ExamTask[]>(`/api/brush-up?${reviewQuery(scope)}${audioQuery(audio)}`),
  finishBrushUpWord: (progressId: number, passed: boolean) => request<void>(`/api/brush-up/${progressId}`, json("POST", { passed })),
  answerReview: (progressId: number, rating: Rating) =>
    request<{ progressId: number; dueAt: string; state: string }>(`/api/review/${progressId}`, json("POST", { rating })),
  /** Lernen: Alle Wörter daraus kommen in den Trainer, auch die späterer Folgen */
  startStudy: (target: StudyTarget) => request<{ added: number }>(studyPath(target), { method: "PUT" }),
  stopStudy: (target: StudyTarget) => request<{ added: number }>(studyPath(target), { method: "DELETE" }),

  downloadBackup: () => download("/api/backup"),
  restoreBackup: (file: File, mode: RestoreMode) => {
    const form = new FormData();
    form.append("file", file);
    return request<RestoreResult>(`/api/backup/restore?mode=${mode}`, { method: "POST", body: form });
  },
  /** Stapel für Anki (.apkg) */
  exportAnki: (words: AnkiWords) =>
    download(`/api/export/anki?${new URLSearchParams({ words, dayStart: learningDayStart().toISOString() })}`),
  startAnkiMediaExport: (options: { words: AnkiWords; audio: boolean; image: boolean }) =>
    request<AnkiMediaExport>("/api/export/anki/media", json("POST", { ...options, dayStart: learningDayStart().toISOString() })),
  /** allowed: Dieser Nutzer darf mit Ton und Bild exportieren */
  ankiMediaExport: () => request<{ allowed: boolean; export: AnkiMediaExport | null }>("/api/export/anki/media"),
  /** Abbrechen oder die fertige Datei löschen */
  discardAnkiMediaExport: () => request<void>("/api/export/anki/media", { method: "DELETE" }),

  /** Alles Importierte in allen Sprachen */
  adminMedia: () => request<Omit<Media, "progress">[]>("/api/admin/media"),
  listMedia: () => request<LibraryMedia[]>("/api/media"),
  /** Alle Titel, der verständlichste zuerst */
  upNext: () => request<RankedMedia[]>("/api/up-next"),
  getMedia: (id: number) => request<MediaDetails>(`/api/media/${id}`),
  /** Wo in den Folgen die gelernten Wörter liegen */
  getMediaPositions: (id: number) => request<MediaPositions>(`/api/media/${id}/positions`),
  getUnitPositions: (id: number) => request<WordPositions>(`/api/media-units/${id}/positions`),
  jlptStats: () => request<JlptLevelStats[]>("/api/jlpt"),
  jlptVocabulary: (level: number) => request<{ mode: LearningMode; items: JlptVocabularyItem[] }>(`/api/jlpt/${level}/vocabulary`),
  kanji: (character: string) => request<KanjiDetails>(`/api/kanji/${encodeURIComponent(character)}`),
  lists: () => request<VocabularyListSummary[]>("/api/lists"),
  getList: (id: number) => request<VocabularyListSummary & { mode: LearningMode; items: ListVocabularyItem[] }>(`/api/lists/${id}`),
  createList: (details: Partial<ListDetails> & { name: string }) => request<{ id: number }>("/api/lists", json("POST", details)),
  updateList: (id: number, details: ListDetails) => request<void>(`/api/lists/${id}`, json("PUT", details)),
  deleteList: (id: number) => request<void>(`/api/lists/${id}`, { method: "DELETE" }),
  /** Inhalt einer exportierten Datei als neue Liste */
  importList: (content: unknown) => request<AddToListResult & { id: number }>("/api/lists/import", json("POST", content)),
  addListWord: (id: number, word: { word: string; meanings: string[]; note: string }) =>
    request<AddToListResult>(`/api/lists/${id}/words`, json("POST", word)),
  /** Wörter aus einer Vokabelliste der App, mediaUnitId = Folge, aus der sie stammen */
  addToList: (id: number, words: { kind: LearningMode; ids: number[]; mediaUnitId?: number }) =>
    request<AddToListResult>(`/api/lists/${id}/words`, json("POST", words)),
  updateListWord: (id: number, wordId: number, change: { reading: string | null; meanings: string[]; note: string }) =>
    request<void>(`/api/lists/${id}/words/${wordId}`, json("PUT", change)),
  removeListWord: (id: number, wordId: number) => request<void>(`/api/lists/${id}/words/${wordId}`, { method: "DELETE" }),
  /** Sätze mit einem Wort aus allen Medien */
  wordPlaces: (lemmaId: number) => request<{ total: number; places: ReviewExample[] }>(`/api/words/${lemmaId}/places`),
  /** Zufällige Videostelle, möglichst nicht wieder `previous` */
  randomScene: (lemmaId: number, previous?: number) =>
    request<ReviewExample>(`/api/words/${lemmaId}/scene${previous === undefined ? "" : `?previous=${previous}`}`),
  features: () => request<{ tmdb: boolean; jellyfin: boolean; dictionary: "ready" | "loading" | "missing"; translation: boolean; bookorbit: boolean }>("/api/features"),
  refreshArtwork: (id: number, override?: { tmdbId: number; type: "tv" | "movie" }) =>
    request<Media>(`/api/media/${id}/artwork`, json("POST", override ?? {})),
  overallProgress: () => request<OverallProgress>("/api/progress"),
  /** Löscht ein ganzes Werk, z. B. ein Buch mit allen Kapiteln */
  deleteMedia: (id: number) => request<void>(`/api/media/${id}`, { method: "DELETE" }),
  /** watchable: Dieser Nutzer darf die ganze Folge schauen */
  getMediaUnit: (id: number) => request<MediaUnit & { mediaTitle: string; watchable: boolean }>(`/api/media-units/${id}`),
  deleteMediaUnit: (id: number) => request<void>(`/api/media-units/${id}`, { method: "DELETE" }),

  /** Wie viel man von einer Folge versteht und welche Wörter vorher am meisten bringen */
  getComprehension: (id: number) => request<Comprehension>(`/api/media-units/${id}/comprehension`),
  getVocabulary: (id: number, mode?: LearningMode) =>
    request<{ mode: LearningMode; items: VocabularyItem[] }>(
      `/api/media-units/${id}/vocabulary${mode ? `?mode=${mode}` : ""}`,
    ),
  getOccurrences: (unitId: number, kind: LearningMode, itemId: number) =>
    request<Occurrence[]>(`/api/media-units/${unitId}/vocabulary/${kind}/${itemId}/occurrences`),
  getContext: (subtitleId: number) => request<ContextLine[]>(`/api/subtitles/${subtitleId}/context`),
  setProgress: (kind: LearningMode, itemId: number, status: ProgressStatus) =>
    request<{ stage: Stage }>(`/api/progress/${kind}/${itemId}`, json("PUT", { status })),

  replaceSubtitles: (unitId: number, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<ImportResult>(`/api/media-units/${unitId}/subtitles`, { method: "PUT", body: form });
  },
  importSubtitles: (form: FormData) => request<ImportResult>("/api/import", { method: "POST", body: form }),
  importBook: (form: FormData) => request<BookImportResult>("/api/books/import", { method: "POST", body: form }),
  /** Seite mit Büchern aus BookOrbit, die erste ist 0 */
  bookOrbitBooks: (language: LearningLanguage, search: string, page: number) =>
    request<{ total: number; books: BookOrbitBook[] }>(`/api/bookorbit/books?${new URLSearchParams({ language, search, page: String(page) })}`),
  bookOrbitImport: (language: LearningLanguage, bookId: number, options: { replace: boolean; libraryId?: number }) =>
    request<BookImportResult>("/api/bookorbit/import", json("POST", { language, bookId, ...options })),
};

/** 83456 ms → "1:23" bzw. "1:02:03" */
export function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Bücher sind Werke wie Serien, ihre Kapitel sind die Folgen */
export const isBook = (media: Pick<Media, "type">) => media.type === "book";
export const isChapter = (unitType: string) => unitType === "chapter";

/** Stelle in der Folge ("1:23") oder im Kapitel ("Sentence 12") */
export const positionLabel = (unitType: string, position: number) =>
  isChapter(unitType) ? t("Sentence {position}", { position }) : formatTime(position);

/** "1 chapter", "12 episodes" */
const counted = {
  episode: "{n} episode|{n} episodes",
  season: "{n} season|{n} seasons",
  chapter: "{n} chapter|{n} chapters",
  sentence: "{n} sentence|{n} sentences",
  "subtitle line": "{n} subtitle line|{n} subtitle lines",
  title: "{n} title|{n} titles",
  word: "{n} word|{n} words",
  form: "{n} form|{n} forms",
  place: "{n} place|{n} places",
  day: "{n} day|{n} days",
} as const satisfies Record<string, MessageKey>;

export const countLabel = (count: number, noun: keyof typeof counted) => t(counted[noun], { n: count });

export const seasonLabel = (season: number | null) =>
  season === null ? t("No season") : season === 0 ? t("Specials") : t("Season {season}", { season });

export function unitLabel(unit: Pick<MediaUnit, "season" | "number" | "title" | "type">): string {
  // Überschriften nennen das Kapitel meist selbst ("第一章 …")
  if (isChapter(unit.type)) return unit.title ?? t("Chapter {number}", { number: unit.number ?? "" });
  const parts: string[] = [];
  if (unit.season !== null) parts.push(t("Season {season}", { season: unit.season }));
  if (unit.number !== null) parts.push(t("Episode {number}", { number: unit.number }));
  if (parts.length === 0) parts.push(unit.type === "movie" ? t("Movie") : t("Single"));
  return unit.title ? `${parts.join(", ")}: ${unit.title}` : parts.join(", ");
}
