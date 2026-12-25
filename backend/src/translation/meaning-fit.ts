import type { NativeLanguage } from "../languages.js";
import { pastParticiple, pastTense, presentParticiple } from "../lib/english/conjugate.js";

/** Sagt nichts über die Bedeutung aus: Artikel, Hilfsverben, Pronomen und Platzhalter der Wörterbücher */
const FILLERS: Record<NativeLanguage, Set<string>> = {
  en: new Set(
    `a an the to be is are am was were been being do does did have has had having will would shall should can could may might must
     of i you he she it we they me him her us them my your his its our their this that these those one oneself someone somebody something
     sth sb esp etc and or as`.split(/\s+/),
  ),
  de: new Set(
    `der die das den dem des ein eine einen einem einer eines zu zum zur sich mich dich uns euch etw etwas jd jdm jdn jemand jemanden jemandem
     ich du er sie es wir ihr ihm ihn ihnen mein dein sein seine seinen ihre ihren unser bin bist ist sind war waren wäre gewesen
     habe hast hat haben hatte hatten werde wirst wird werden wurde wurden worden und oder als`.split(/\s+/),
  ),
};

/** Geben einem Verb eine andere Bedeutung: "give" ist nicht "give up", "stehen" nicht "auf ... stehen" */
const PARTICLES: Record<NativeLanguage, Set<string>> = {
  en: new Set("up out off down away over back not".split(" ")),
  de: new Set("auf aus ab an vor nach ein mit weg zurück nicht um".split(" ")),
};

/** Starke Verben, deren Vergangenheit sich nicht aus der Grundform ableiten lässt */
const GERMAN_IRREGULAR = new Map(
  `aß gegessen essen|ging gegangen gehen|stand gestanden stehen|verstand verstanden verstehen|kam gekommen kommen|nahm genommen nimmt nimm nehmen
  sprach gesprochen spricht sprechen|sah gesehen sieht sehen|gab gegeben gibt geben|lief laufen|schlief schlafen|rief rufen|ließ lassen|hielt halten
  fiel fallen|schrieb geschrieben schreiben|blieb geblieben bleiben|fand gefunden finden|trank getrunken trinken|sang gesungen singen|sprang gesprungen springen
  half geholfen hilft helfen|starb gestorben stirbt sterben|warf geworfen wirft werfen|traf getroffen trifft treffen|las gelesen liest lesen|saß gesessen sitzen
  lag gelegen liegen|flog geflogen fliegen|zog gezogen ziehen|verlor verloren verlieren|wusste gewusst weiß wissen|dachte gedacht denken|brachte gebracht bringen
  tat getan tun|log gelogen lügen|schwamm geschwommen schwimmen|begann begonnen beginnen|vergaß vergessen vergisst|kannte gekannt kennen
  war waren wäre gewesen bin bist ist sind sein`
    .split(/[|\n]/)
    .flatMap((entry) => {
      const forms = entry.trim().split(" ");
      return forms.map((form) => [form, forms[0]] as const);
    }),
);

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+(?:['’]\p{L}+)?/gu) ?? [];

const plural = (word: string) => (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|z|ch|sh|o)$/.test(word) ? `${word}es` : `${word}s`);
const englishForms = (word: string) => [word, plural(word), `${word}s`, `${word}'s`, `${word}’s`, pastTense(word), pastParticiple(word), presentParticiple(word)];

const withoutUmlauts = (word: string) => word.replaceAll("ä", "a").replaceAll("ö", "o").replaceAll("ü", "u").replaceAll("ß", "ss");

/** Umlaute und Endungen weg: "schläft", "schlafen" und "geschlafen" ergeben alle "schlaf" */
function germanStem(word: string): string {
  const base = withoutUmlauts(word);
  const bare = /^ge.{4,}(t|en)$/.test(base) ? base.slice(2) : base;
  return bare.replace(/(?<=.{3})(test|tet|ten|te|est|et|en|em|er|es|st|e|n|t|s)$/, "");
}

function sameWord(a: string, b: string, language: NativeLanguage): boolean {
  if (a === b) return true;
  if (language === "en") return englishForms(a).includes(b) || englishForms(b).includes(a);
  const irregular = GERMAN_IRREGULAR.get(a);
  if (irregular !== undefined && irregular === GERMAN_IRREGULAR.get(b)) return true;
  // "Haus" sieht selbst nach einer Endung aus, deshalb auch gegen das ganze Wort: "Häuser" ergibt "haus"
  const [stemA, stemB] = [germanStem(a), germanStem(b)];
  return stemA === stemB || stemA === withoutUmlauts(b) || stemB === withoutUmlauts(a);
}

/**
 * Meint die Übersetzung dasselbe wie die Bedeutung aus dem Wörterbuch? Verglichen werden die Wörter, unabhängig von
 * Beugung und Artikel. Synonyme erkennt der Vergleich nicht, ein Nein heißt also nur "steht so nicht da".
 */
export function fitsMeaning(translation: string, meaning: string, language: NativeLanguage): boolean {
  const significant = (all: string[]) => {
    const rest = all.filter((word) => !FILLERS[language].has(word));
    return rest.length ? rest : all;
  };
  const particles = (all: string[]) => all.filter((word) => PARTICLES[language].has(word)).sort().join();
  const translated = significant(words(translation));
  if (!translated.length) return false;

  // Klammern sind Erklärungen, Komma und Strichpunkt trennen Synonyme
  return meaning
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .split(/[;,/]/)
    .map((part) => significant(words(part)))
    .some((part) => {
      if (!part.length || particles(part) !== particles(translated)) return false;
      const inBoth = part.filter((word) => translated.some((other) => sameWord(word, other, language))).length;
      return inBoth === part.length || (inBoth >= translated.length && inBoth * 2 >= part.length);
    });
}

export interface MeaningGroup<T> {
  /** Bedeutung aus dem Wörterbuch, sonst die Übersetzung aus dem ersten Satz der Gruppe */
  meaning: string;
  inDictionary: boolean;
  items: T[];
}

/**
 * Fasst Sätze zusammen, in denen ein Wort dasselbe heißt. Passen mehrere Bedeutungen, zählt die mit den meisten
 * Sätzen, damit möglichst wenige Gruppen entstehen. Was nicht im Wörterbuch steht, wird untereinander verglichen.
 */
export function groupByMeaning<T extends { word: string }>(items: T[], meanings: string[], language: NativeLanguage): MeaningGroup<T>[] {
  const groups: MeaningGroup<T>[] = [];
  let open = items;
  for (;;) {
    const candidates = meanings.map((meaning) => ({ meaning, inDictionary: true, items: open.filter((item) => fitsMeaning(item.word, meaning, language)) }));
    const best = candidates.reduce<MeaningGroup<T> | null>((a, b) => (b.items.length > (a?.items.length ?? 0) ? b : a), null);
    if (!best) break;
    groups.push(best);
    open = open.filter((item) => !best.items.includes(item));
  }
  for (const item of open) {
    const same = groups.find(
      (group) => !group.inDictionary && (fitsMeaning(item.word, group.meaning, language) || fitsMeaning(group.meaning, item.word, language)),
    );
    if (same) same.items.push(item);
    else groups.push({ meaning: item.word, inDictionary: false, items: [item] });
  }
  return groups.sort((a, b) => b.items.length - a.items.length);
}
