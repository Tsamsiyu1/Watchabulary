import type { NativeLanguage } from "../languages.js";
import type { PushMessage } from "./push.js";

/** Benachrichtigungen erscheinen ohne die App, deshalb übersetzt sie der Server und nicht wie sonst die Oberfläche */

export type ReminderKind = "daily" | "evening" | "threshold" | "snooze";

export interface ReminderFacts {
  /** Anzeigename */
  name: string;
  /** Neue Karten und Wiederholungen */
  due: number;
  /** Davon Wiederholungen */
  reviews: number;
  /** Lerntage in Folge, ohne heute, wenn heute noch nichts gelernt wurde */
  streak: number;
  learnedToday: boolean;
  /** Ein Wort, das ansteht, und die Serie dazu */
  example: { word: string; source: string | null } | null;
}

export interface NewEpisode {
  id: number;
  mediaId: number;
  series: string;
  season: number | null;
  number: number | null;
  title: string | null;
  /** So viel versteht der Nutzer schon, in Prozent */
  understood: number | null;
}

interface Texts {
  /** Mehrere Fassungen, jeden Tag ist eine andere dran */
  titles: Record<ReminderKind, ((name: string) => string)[]>;
  waiting: (due: number) => string;
  tooMany: (reviews: number) => string;
  streak: (days: number) => string;
  example: ((word: string, source: string | null) => string)[];
  open: string;
  snooze: string;
  episodeTitle: (series: string) => string;
  episodesTitle: (count: number) => string;
  episodeReady: (episode: string, name: string) => string;
  understood: (percent: number) => string;
  more: (count: number) => string;
  test: (name: string) => string;
}

const texts: Record<NativeLanguage, Texts> = {
  en: {
    titles: {
      daily: [(name) => `Hi ${name}, ready for your words?`, (name) => `Time to review, ${name}`, (name) => `${name}, a quick round?`],
      evening: [(name) => `Still time for a round, ${name}`, (name) => `${name}, a few words before bed?`],
      threshold: [(name) => `${name}, your reviews are piling up`],
      snooze: [(name) => `Now, ${name}?`, (name) => `Here I am again, ${name}`],
    },
    waiting: (due) => `${due} ${due === 1 ? "card is" : "cards are"} waiting for you.`,
    tooMany: (reviews) => `${reviews} ${reviews === 1 ? "word is" : "words are"} due for review.`,
    streak: (days) => `You have learned ${days} days in a row. Keep it going!`,
    example: [
      (word, source) => (source ? `Do you still know ${word} from “${source}”?` : `Do you still know ${word}?`),
      (word, source) => (source ? `${word} from “${source}” is one of them.` : `${word} is one of them.`),
    ],
    open: "Learn now",
    snooze: "Remind me later",
    episodeTitle: (series) => `New episode: ${series}`,
    episodesTitle: (count) => `${count} new episodes`,
    episodeReady: (episode, name) => `${episode} is ready for you, ${name}.`,
    understood: (percent) => `You already understand ${percent}% of it.`,
    more: (count) => `and ${count} more`,
    test: (name) => `Hi ${name}, this is what your notifications look like.`,
  },
  de: {
    titles: {
      daily: [(name) => `Hallo ${name}, bereit für deine Wörter?`, (name) => `Zeit zum Wiederholen, ${name}`, (name) => `${name}, eine kurze Runde?`],
      evening: [(name) => `Noch Zeit für eine Runde, ${name}?`, (name) => `${name}, noch ein paar Wörter vor dem Schlafen?`],
      threshold: [(name) => `${name}, deine Wiederholungen stapeln sich`],
      snooze: [(name) => `Passt es jetzt, ${name}?`, (name) => `Da bin ich wieder, ${name}`],
    },
    waiting: (due) => (due === 1 ? "1 Karte wartet auf dich." : `${due} Karten warten auf dich.`),
    tooMany: (reviews) => (reviews === 1 ? "1 Wort ist zum Wiederholen fällig." : `${reviews} Wörter sind zum Wiederholen fällig.`),
    streak: (days) => `Du hast ${days} Tage in Folge gelernt. Bleib dran!`,
    example: [
      (word, source) => (source ? `Weißt du noch, was ${word} aus „${source}“ heißt?` : `Weißt du noch, was ${word} heißt?`),
      (word, source) => (source ? `Mit dabei: ${word} aus „${source}“.` : `Mit dabei: ${word}.`),
    ],
    open: "Jetzt lernen",
    snooze: "Später erinnern",
    episodeTitle: (series) => `Neue Folge: ${series}`,
    episodesTitle: (count) => `${count} neue Folgen`,
    episodeReady: (episode, name) => `${episode} ist bereit für dich, ${name}.`,
    understood: (percent) => `Du verstehst schon ${percent} % davon.`,
    more: (count) => `und ${count} weitere`,
    test: (name) => `Hallo ${name}, so sehen deine Benachrichtigungen aus.`,
  },
};

/** Ab so vielen Tagen in Folge lohnt es sich, davon zu schreiben */
const MIN_STREAK = 2;
/** So viele Folgen nennt eine Nachricht einzeln */
const MAX_EPISODES = 3;

const pick = <T>(variants: T[], day: number) => variants[day % variants.length];

const buttons = (language: NativeLanguage, snooze: boolean): PushMessage["actions"] => [
  { action: "open", title: texts[language].open },
  ...(snooze ? [{ action: "snooze" as const, title: texts[language].snooze }] : []),
];

/** `day`: fortlaufende Nummer des Tages, damit nicht jeden Tag dasselbe dasteht */
export function reminderMessage(kind: ReminderKind, facts: ReminderFacts, { language, snooze, day }: { language: NativeLanguage; snooze: boolean; day: number }): PushMessage {
  const text = texts[language];
  // Eine Serie, die heute noch reißen kann, treibt abends mehr an als ein einzelnes Wort
  const showStreak = facts.streak >= MIN_STREAK && !facts.learnedToday && (kind === "evening" || !facts.example);
  const extra = showStreak ? text.streak(facts.streak) : facts.example && pick(text.example, day)(facts.example.word, facts.example.source);
  const amount = kind === "threshold" ? text.tooMany(facts.reviews) : text.waiting(facts.due);
  return {
    tag: "reminder",
    title: pick(text.titles[kind], day)(facts.name),
    body: extra ? `${amount} ${extra}` : amount,
    url: "/review",
    badge: facts.due,
    actions: buttons(language, snooze),
  };
}

const episodeCode = ({ season, number, title }: NewEpisode) =>
  number === null ? (title ?? "") : `${season === null ? "" : `S${season}`}E${number}`;

export function episodesMessage(episodes: NewEpisode[], name: string, language: NativeLanguage): PushMessage {
  const text = texts[language];
  const [first] = episodes;
  if (episodes.length === 1) {
    const code = episodeCode(first);
    const label = first.title && first.title !== code ? (language === "de" ? `${code} „${first.title}“` : `${code} “${first.title}”`) : code;
    const ready = text.episodeReady(label, name);
    return {
      tag: "episodes",
      title: text.episodeTitle(first.series),
      body: first.understood === null ? ready : `${ready} ${text.understood(first.understood)}`,
      url: `/episode/${first.id}`,
    };
  }
  const listed = episodes.slice(0, MAX_EPISODES).map((episode) => `${episode.series} ${episodeCode(episode)}`);
  const rest = episodes.length - listed.length;
  return {
    tag: "episodes",
    title: text.episodesTitle(episodes.length),
    body: listed.join(", ") + (rest ? ` ${text.more(rest)}` : ""),
    url: episodes.every(({ mediaId }) => mediaId === first.mediaId) ? `/series/${first.mediaId}` : "/library",
  };
}

export const testMessage = (name: string, { language, snooze }: { language: NativeLanguage; snooze: boolean }): PushMessage => ({
  tag: "reminder",
  title: "Watchabulary",
  body: texts[language].test(name),
  url: "/review",
  actions: buttons(language, snooze),
});
