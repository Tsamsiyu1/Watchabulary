import { ref, shallowRef } from "vue";

import type { NativeLanguage } from "../languages";
import type german from "./de";

/*
 * Texte der Oberfläche. Im Code steht der englische Text, er ist zugleich der Schlüssel der Übersetzungen:
 *
 *   t("Save")                                          fester Text
 *   t("Delete {name}?", { name })                      mit Platzhaltern, Zahlen bekommen Tausenderpunkte
 *   t("{n} word|{n} words", { n })                     Einzahl und Mehrzahl, `n` entscheidet
 *   t("Review##noun")                                  gleicher Text, andere Übersetzung. Was hinter ## steht, erscheint nie.
 *   <TextWith text="Open {link}."><template #link>…    Links und Hervorhebungen mitten im Satz
 *
 * Eine weitere Sprache braucht eine Datei wie de.ts und einen Eintrag in `loaders`. Fehlt dort ein Text, meldet es die
 * Typprüfung. Meldungen des Servers übersetzt `serverText`, sie stehen in de-server.ts.
 */

/** Alle Texte der Oberfläche, Deutsch ist dafür die vollständige Liste */
export type MessageKey = keyof typeof german.texts;

export interface Translation {
  texts: Record<MessageKey, string>;
  /** Meldungen des Servers, Schlüssel ist der englische Text mit Platzhaltern */
  server: Record<string, string>;
}

export type Values = Record<string, string | number>;

/** Sprache der Oberfläche. Es sind dieselben, die man als eigene Sprache wählen kann. */
export type UiLanguage = NativeLanguage;

const loaders: Record<Exclude<UiLanguage, "en">, () => Promise<{ default: Translation }>> = {
  de: () => import("./de"),
};
const isTranslated = (language: string): language is keyof typeof loaders => language in loaders;

/** Schreibweise von Datum und Zahlen */
const locales: Record<UiLanguage, string> = { en: "en-GB", de: "de-DE" };

export const uiLanguage = ref<UiLanguage>("en");
const translation = shallowRef<Translation | null>(null);
/** Zählt mit, damit eine langsam geladene Sprache keine später gewählte überschreibt */
let latest = 0;

/** Schaltet die Oberfläche um. Lässt sich die Übersetzung nicht laden, bleibt alles, wie es ist. */
export async function setUiLanguage(language: UiLanguage) {
  const request = ++latest;
  if (language === uiLanguage.value) return;
  try {
    const loaded = isTranslated(language) ? (await loaders[language]()).default : null;
    if (request !== latest) return;
    translation.value = loaded;
    uiLanguage.value = language;
    document.documentElement.lang = language;
  } catch (error) {
    console.warn("Translation:", error);
  }
}

/** Die erste Sprache des Browsers, die es hier gibt */
export function browserLanguage(): UiLanguage {
  const wanted = navigator.languages.map((tag) => tag.split("-")[0].toLowerCase());
  return wanted.find((language): language is UiLanguage => language in locales) ?? "en";
}

const locale = () => locales[uiLanguage.value];

/** In dieser Reihenfolge stehen die Formen eines Texts mit Mehrzahl */
const PLURAL_ORDER: Intl.LDMLPluralRule[] = ["zero", "one", "two", "few", "many", "other"];

function pickForm(text: string, values: Values): string {
  const forms = text.split("|");
  if (forms.length === 1) return text;
  const rules = new Intl.PluralRules(locale());
  const used = PLURAL_ORDER.filter((category) => rules.resolvedOptions().pluralCategories.includes(category));
  return forms[used.indexOf(rules.select(Number(values.n)))] ?? forms[forms.length - 1];
}

/** Übersetzt, aber noch mit Platzhaltern. Für TextWith, sonst `t`. */
export const template = (key: MessageKey, values: Values = {}) => pickForm(translation.value?.texts[key] ?? key.replace(/##.*$/, ""), values);

export const fill = (text: string, values: Values) =>
  text.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = values[name];
    return value === undefined ? placeholder : typeof value === "number" ? formatNumber(value) : value;
  });

export const t = (key: MessageKey, values: Values = {}): string => fill(template(key, values), values);

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions) => value.toLocaleString(locale(), options);
/** 50 → „50%“ oder „50 %“ */
export const formatPercent = (value: number) => formatNumber(value / 100, { style: "percent" });
export const formatDate = (date: string | Date, options: Intl.DateTimeFormatOptions) => new Date(date).toLocaleString(locale(), options);

// --- Meldungen des Servers ----------------------------------------------

interface Pattern {
  expression: RegExp;
  names: string[];
  translated: string;
}
const patterns = new WeakMap<Translation, Pattern[]>();

/** Aus „Season {n} is missing“ wird ein Suchmuster. Die mit dem meisten festen Text zuerst, sonst gewinnt ein zu allgemeines. */
function patternsOf(current: Translation): Pattern[] {
  let found = patterns.get(current);
  if (!found) {
    const fixed = (text: string) => text.replace(/\{\w+\}/g, "").length;
    found = Object.entries(current.server)
      .filter(([text]) => text.includes("{"))
      .sort(([a], [b]) => fixed(b) - fixed(a))
      .map(([text, translated]) => ({
        expression: new RegExp(`^${text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([^]*?)")}$`),
        names: [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]),
        translated,
      }));
    patterns.set(current, found);
  }
  return found;
}

/**
 * Der Server antwortet immer englisch. Bekannte Meldungen erscheinen in der Sprache der Oberfläche, auch wenn sie
 * ineinander stecken, unbekannte (etwa von Jellyfin) bleiben, wie sie sind.
 */
export function serverText(text: string): string {
  const current = translation.value;
  if (!current) return text;
  const exact = current.server[text];
  if (exact !== undefined) return exact;
  for (const { expression, names, translated } of patternsOf(current)) {
    const match = expression.exec(text);
    if (match) return fill(translated, Object.fromEntries(names.map((name, i) => [name, serverText(match[i + 1])])));
  }
  return text;
}

/** Merkmale einer Form, z. B. „polite · past“ */
export const grammarText = (text: string) => text.split(" · ").map(serverText).join(" · ");

/** Fundstelle eines Satzes, z. B. „Detektiv Conan · Episode 3“. Der Titel davor bleibt, wie er ist. */
export function sourceText(source: string): string {
  const match = /^(.*) · (Episode|Chapter) (\d+)$/s.exec(source);
  if (!match) return source;
  return `${match[1]} · ${match[2] === "Episode" ? t("Episode {number}", { number: match[3] }) : t("Chapter {number}", { number: match[3] })}`;
}
