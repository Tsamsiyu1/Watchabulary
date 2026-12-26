import { germanVerb, usesSein, type GermanVerb } from "../lib/german/verbs.js";
import { COPULA, GRAMMATICAL, RESULT, STATIVE, type FormInput } from "./form-rules.js";

/**
 * Das Gegenstück zu formMeanings für deutsche Bedeutungen: Aus "essen" und 食べなかった wird "hat nicht gegessen".
 * Gegenwart und Zukunft bleiben im Infinitiv wie im Wörterbuch ("nicht essen können"), erst Vergangenheit, Bedingung
 * und Befehl beugen das Verb.
 */

/** Ein Verb samt allem, was davor steht: "sich nicht an etw. erinnern" */
interface Phrase {
  verb: GermanVerb;
  /** "sich" steht vor der Verneinung */
  reflexive: boolean;
  /** Alles andere vor dem Verb, z. B. "ein Bad", "gegessen" (werden), "essen" (können) */
  rest: string;
  /** Hinter dem Verb: " auf" bei "sich verlassen auf", ", zu essen" bei "versuchen, zu essen" */
  tail: string;
  negative: boolean;
  /** "gerade", "wohl", steht vor der Verneinung */
  adverbs: string[];
  /** Hinweise in Klammern am Ende */
  notes: string[];
  /** Eigenschaft statt Handlung, "sein" fällt in der Gegenwart weg: "nicht kalt" */
  adjective?: boolean;
  /** Vergangenheit mit "hatte" und "war": "noch nicht gegessen haben" */
  perfect?: boolean;
  /** Was bei einer Möglichkeitsform gekonnt wird, für den Befehl: 待て gehört zu 待てる */
  ability?: Phrase;
}

const verb = (infinitive: string): GermanVerb => germanVerb(infinitive)!;

/** 〜ている ist hier auch auf Deutsch ein Zustand: 覚えている = sich erinnern */
const GERMAN_STATIVE = new Set([...STATIVE, "覚える", "おぼえる", "住む", "生きる", "暮らす", "困る", "向く", "間に合う"]);

const PRETERITE: Record<string, string> = {
  sein: "war", haben: "hatte", werden: "wurde", können: "konnte", wollen: "wollte", müssen: "musste", dürfen: "durfte", sollen: "sollte", mögen: "mochte", wissen: "wusste", kennen: "kannte",
};
const MODALS = new Set(["können", "wollen", "müssen", "dürfen", "sollen", "mögen"]);
const PREPOSITIONS = new Set("auf an von mit zu gegen über für nach um vor bei in aus unter durch zwischen ohne".split(" "));
/** "kein" statt "nicht" vor Nomen ohne Artikel */
const NO: Record<string, string> = {
  Angst: "keine", Hunger: "keinen", Durst: "keinen", Pause: "keine", Feierabend: "keinen", Geräusche: "keine", Albträume: "keine", Groll: "keinen", Übung: "keine", Mist: "keinen",
  Tagebuch: "kein", Respekt: "keinen", Geld: "kein", Zeit: "keine", Lust: "keine", Spaß: "keinen", Erfolg: "keinen", Sorgen: "keine", Mitleid: "kein", Vertrauen: "kein", Probleme: "keine", Glück: "kein", Mühe: "keine", Schmerzen: "keine",
};
/** Bei Adjektiven im Japanischen sind nur diese deutschen Infinitive Verben, "verlassen" und "bescheiden" dagegen nicht */
const ADJECTIVE_VERBS = new Set(["sein", "haben", "wollen", "mögen", "lieben", "können", "brauchen", "wirken", "aussehen", "scheinen", "hassen", "fühlen", "klingen", "riechen", "schmecken", "möchten"]);

/** Sehen bei Adjektiven wie ein Verb aus */
const NOT_VERBS = new Set(["verlassen", "bescheiden", "geschehen", "besessen", "erfahren", "überlegen", "vergessen", "gefallen", "betrunken", "befangen"]);

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" ");

/** Was vor "nicht" steht: jmdn., etw., den Blick */
const LEADING = /^(?:(?:mich|jmdn?m?\.|jmd[mn]\.|jemand(?:en|em)|etw\.|etwas|es|das|(?:den|die|das|dem|sein|seine[nr]?) \p{Lu}[\p{L}-]*)(?= |$) ?)+/u;

/** Alles vor dem Verb in der richtigen Reihenfolge */
function middle({ reflexive, rest, negative, adverbs, adjective }: Phrase, pronoun = "sich"): string {
  // "etwas Passendes" bleibt zusammen
  const match = (!adjective && LEADING.exec(rest)?.[0]) || "";
  const leading = /^etwas$/.test(match.trim()) && /^\p{Lu}/u.test(rest.slice(match.length)) ? "" : match;
  const following = rest.slice(leading.length);
  const start = [reflexive && pronoun, leading.trim(), ...adverbs];
  if (!negative) return join(...start, following);
  const noun = /^\p{Lu}[\p{L}]*/u.exec(following)?.[0];
  if (/^ein(e[nmr]?)?(?= )/.test(following)) return join(...start, `k${following}`);
  if (noun && NO[noun]) return join(...start, NO[noun], following);
  return join(...start, "nicht", following);
}

const closing = (p: Phrase, mark = "") => p.tail + mark + (p.notes.length ? ` (${p.notes.join(", ")})` : "");

const infinitive = (p: Phrase) => join(middle(p), !p.adjective && p.verb.infinitive) + closing(p);

/** "zu essen", "aufzustehen", "sich zu erinnern" */
function withZu(p: Phrase): string {
  const { infinitive: full, prefix } = p.verb;
  return join(middle(p), prefix ? `${prefix}zu${full.slice(prefix.length)}` : `zu ${full}`) + p.tail;
}

function past(p: Phrase): string {
  const simple = PRETERITE[p.verb.infinitive];
  if (simple) return join(simple, middle(p)) + closing(p);
  // fallen lassen, essen lassen: Infinitiv statt "gelassen"
  const last = p.rest.split(" ").at(-1)!;
  const participle = p.verb.infinitive === "lassen" && /[a-zäöü]n$/.test(last) && germanVerb(last) ? "lassen" : p.verb.participle;
  return join(usesSein(p.verb) && !p.reflexive ? "ist" : "hat", middle(p), participle) + closing(p);
}

/** Mit dem Verb am Ende: "nicht aufsteht" */
const subordinate = (p: Phrase) => join(middle(p), p.verb.present) + closing(p);

function command(p: Phrase, before = "", mark = "!"): string {
  const { imperative, prefix } = p.verb;
  // "sich etw. ansehen": dir
  const pronoun = /^(etw\.|etwas|ein|eine|einen|den|die|das) /.test(`${p.rest} `) ? "dir" : "dich";
  return join(before, imperative, middle(p, pronoun), prefix) + closing(p, mark);
}

/** Hängt ein Hilfsverb dahinter: "essen" + "können" */
const wrap = (p: Phrase, infinitiveOfHelper: string, inner = p.verb.infinitive): Phrase => ({
  ...p,
  verb: verb(infinitiveOfHelper),
  rest: join(p.rest, inner),
  adjective: false,
  ability: undefined,
});
const note = (p: Phrase, text: string): Phrase => ({ ...p, notes: [...p.notes, text] });

/** Teilt an Kommas, aber nicht in Klammern */
const splitTop = (text: string) => text.split(/, (?![^(]*\))/);

function parsePhrase(text: string, isAdjective: boolean): Phrase | null {
  const notes: string[] = [];
  // "verteilen (können)"
  let core = text.trim().replace(/ \((können|lassen)\)$/, " $1");
  // "sein (Kopula)", "kommen (sehr höflich)"
  for (let match; (match = /^(.+?) \(([^()]*)\)$/.exec(core)); core = match[1]) notes.unshift(match[2]);
  if (!core || /[!?…„“]|-$/.test(core)) return null;

  let words = core.split(" ");
  let tail = "";
  if (words.length > 1 && PREPOSITIONS.has(words.at(-1)!) && germanVerb(words.at(-2)!)) {
    tail = ` ${words.at(-1)}`;
    words = words.slice(0, -1);
  }
  // "vorgeben zu schlafen"
  if (words.length > 2 && words.at(-2) === "zu" && germanVerb(words.at(-3)!)) {
    tail = ` ${words.slice(-2).join(" ")}`;
    words = words.slice(0, -2);
  }
  const negative = words[0] === "nicht" && words.length > 1;
  if (negative) words = words.slice(1);
  if (/^(kein(e[nmrs]?)?|nichts?)$/.test(words[0])) return null;
  const reflexive = words[0] === "sich";
  if (reflexive) words = words.slice(1);
  const base = { reflexive, tail, negative, adverbs: [], notes };

  const last = words.at(-1) ?? "";
  const head = /^[a-zäöüß]+n$/.test(last) ? germanVerb(last) : null;
  if (head && (!isAdjective || ADJECTIVE_VERBS.has(last) || ((reflexive || words.length > 1) && !NOT_VERBS.has(last)))) {
    const rest = words.slice(0, -1).join(" ");
    const phrase: Phrase = { ...base, verb: head, rest };
    if (last === "können" && rest) {
      const ability = parsePhrase(join(reflexive && "sich", rest), false);
      if (ability) phrase.ability = ability;
    }
    return phrase;
  }
  // "es scheint", "tut mir leid": schon ein ganzer Satz
  if (!isAdjective || reflexive || /^(es|da|dass|als|wie|geht|tut)( |$)/.test(core)) return null;
  return { ...base, verb: verb("sein"), rest: words.join(" "), adjective: true };
}

/** Hängt die Endungen von innen nach außen an, wie build in form-meaning.ts */
function build(start: Phrase, input: FormInput, asPotential: boolean): Phrase | null {
  let p = start;
  const { grammar, baseForm } = input;
  const steps = grammar.filter((tag) => STEPS.has(tag));
  const canAct = !["sein", "werden", "haben"].includes(start.verb.infinitive) && !MODALS.has(start.verb.infinitive);
  for (const [index, tag] of steps.entries()) {
    const next = steps[index + 1];
    const previous = steps[index - 1];
    switch (tag) {
      case "causative":
        if (next === "benefactiveGet") p = wrap(p, "dürfen");
        else if (next === "passive" || next === "potentialPassive") p = wrap(p, "müssen");
        else {
          p = wrap(p, "lassen");
          if (next === "benefactiveReceive" || next === "request") p = { ...p, rest: join("mich", p.rest), reflexive: false };
        }
        break;
      case "potential":
        if (p.verb.infinitive !== "können") p = { ...wrap(p, "können"), ability: p };
        break;
      case "potentialPassive":
      case "passive":
        if (previous === "causative") break;
        if (tag === "potentialPassive" && asPotential) {
          if (p.verb.infinitive !== "können") p = wrap(p, "können");
        } else if (p.reflexive || usesSein(p.verb) || !canAct) return null;
        else p = wrap(p, "werden", p.verb.participle);
        break;
      case "progressive":
        if (p.verb.infinitive === "können" || p.verb.infinitive === "müssen" || previous === "completive") break;
        if (index === 0 && (GERMAN_STATIVE.has(baseForm) || !canAct) && !RESULT.has(baseForm)) break;
        if (grammar.includes("imperative") || next === "request") p = { ...p, adverbs: [...p.adverbs, "weiter"] };
        else if (index === 0 && RESULT.has(baseForm)) {
          // 死んでいる ist ein Zustand: gestorben sein. "da sein" ist selbst schon einer
          if (!["sein", "haben"].includes(p.verb.infinitive)) p = { ...wrap(p, usesSein(p.verb) && !p.reflexive ? "sein" : "haben", p.verb.participle), perfect: true };
        } else if (grammar.includes("past") && next === undefined && !grammar.includes("negative") && !PRETERITE[p.verb.infinitive]) {
          p = { ...p, verb: verb("sein"), rest: "gerade dabei", reflexive: false, tail: `, ${withZu(p)}` };
        } else p = { ...p, adverbs: [...p.adverbs, "gerade"] };
        break;
      case "resultative":
        if (!canAct) break;
        p = wrap(p, "sein", p.verb.participle);
        break;
      case "completive":
        if (!grammar.includes("volitional") && !grammar.includes("imperative")) p = note(p, "ganz / leider");
        break;
      case "try":
        p = { ...p, verb: verb("versuchen"), rest: "", reflexive: false, tail: `, ${withZu(p)}` };
        break;
      case "prepare":
        p = note(p, "im Voraus");
        break;
      case "desire":
        p = wrap(p, "wollen");
        break;
      case "benefactiveReceive":
        p = note(p, "für mich");
        break;
      case "benefactiveGive":
        p = note(p, "für jmdn.");
        break;
      case "benefactiveGet":
        if (previous !== "causative") p = wrap(p, "lassen");
        break;
      case "rude":
        p = note(p, "abwertend");
        break;
    }
  }
  return p;
}
const STEPS = new Set([
  "causative", "passive", "potentialPassive", "potential", "progressive", "resultative", "completive", "try", "prepare", "desire", "benefactiveReceive", "benefactiveGive",
  "benefactiveGet", "request", "rude",
]);

/** Setzt Zeit, Verneinung und Satzart. null, wenn es die Bedeutung so nicht gibt. */
function finish(phrase: Phrase, { surface, grammar }: FormInput): string | null {
  const has = (tag: string) => grammar.includes(tag);
  let p = phrase;
  if (has("negative")) {
    // 嫌じゃない: "nicht wollen" noch einmal verneint ist nicht "wollen"
    if (/^(nichts|nie|niemand|kein(e[nmrs]?)?)( |$)/.test(p.rest)) return null;
    if (p.negative && ["mögen", "wollen"].includes(p.verb.infinitive)) p = { ...p, verb: verb("haben"), rest: "nichts dagegen", negative: false };
    else p = { ...p, negative: !p.negative };
  }
  if (has("request")) return command(p.ability ? { ...p.ability, negative: p.negative } : p, "bitte", "");
  if (has("imperative")) {
    const what = p.ability ? { ...p.ability, negative: p.negative } : p;
    return MODALS.has(what.verb.infinitive) ? null : command(what);
  }
  if (has("volitional") && p.ability) p = p.ability;
  if (has("volitional")) return `lass uns ${infinitive({ ...p, reflexive: false })} / ich werde ${join(middle(p, "mich"), p.verb.infinitive)}${closing(p)}`;
  if (has("conditional")) {
    // なきゃ, なくちゃ: der Rest des Satzes (…だめだ) fällt weg
    if (has("negative") && /(なきゃ|にゃ|なくちゃ)$/.test(surface)) return infinitive(wrap({ ...p, negative: phrase.negative }, "müssen"));
    return `wenn … ${subordinate(p)}`;
  }
  if (has("negative") && /(ないで|ねえで|ず|ずに)$/.test(surface)) return `ohne ${withZu({ ...p, negative: false })}`;

  if (has("hearsay")) p = { ...p, adverbs: ["anscheinend", ...p.adverbs] };
  if (has("conjecture")) p = { ...p, adverbs: ["wohl", ...p.adverbs] };
  // 食べていない heißt meistens, dass es noch nicht passiert ist
  if (has("negative") && has("progressive") && p.adverbs.at(-1) === "gerade" && !p.adjective) {
    const plain = { ...p, adverbs: p.adverbs.slice(0, -1) };
    const done = { ...wrap(plain, usesSein(p.verb) && !p.reflexive ? "sein" : "haben", p.verb.participle), adverbs: [...plain.adverbs, "noch"] };
    return has("past") ? past(done) : `${infinitive(p)} / ${infinitive(done)}`;
  }
  let text = has("past") ? past(p) : infinitive(p);
  if (has("teForm")) text += " und …";
  else if (has("stem")) text += " (und …)";
  if (has("confirmation")) text += ", oder?";
  return text;
}

/** Feste Wendungen, deren Bedeutung sich nicht aus den Teilen ergibt, wie in form-meaning.ts */
function fixedExpression({ surface, baseForm, grammar }: FormInput): string[] {
  if (!grammar.includes("negative") || grammar.includes("past")) return [];
  if (["しれる", "知れる"].includes(baseForm)) return ["vielleicht (〜かもしれない)"];
  if (baseForm === "いける" || /^いか[んぬ]$/.test(surface)) return ["nicht dürfen, nicht gut (〜てはいけない)"];
  if (baseForm === "なる" && /^なら(ない|ねえ|ん|ぬ)$|^なりません$/.test(surface)) return ["müssen (〜なければならない)"];
  if (/^す[みい]ません$|^すまん$|^すまない$/.test(surface)) return ["Entschuldigung"];
  return [];
}

/** だ und です: じゃない ist "ist nicht", nicht "ist" */
function copula({ grammar }: FormInput, meanings: readonly string[]): string[] {
  const has = (tag: string) => grammar.includes(tag);
  // や (Dialekt): やろ gilt der Analyse als Absicht
  const guess = has("conjecture") || has("volitional");
  const changes = guess || ["negative", "past", "hearsay", "conditional"].some(has);
  if (!changes || !meanings.some((meaning) => /^(sein|ist|sind|bin|bist)(?=$|[ ,;(])/.test(meaning))) return [...meanings];

  const extras = [has("hearsay") && "anscheinend", guess && "wohl", has("negative") && "nicht"];
  return (has("past") ? ["war", "waren"] : ["ist", "sind"]).map((form) =>
    has("conditional") ? join("wenn …", ...extras, form) : join(form, ...extras, has("teForm") && "und …"),
  );
}

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const NOTE = /\(([^()]*)\)/g;

/** Eine Bedeutung wie "alles klar (わかった)" gilt nur für diese eine Form, "(影響を及ぼす) ausüben" dagegen für das Wort */
function forOtherForm(meaning: string, baseForm: string): string[] {
  return [...meaning.matchAll(NOTE)].map((match) => match[1]).filter((text) => JAPANESE.test(text) && !text.includes(baseForm));
}

function inflectMeaning(meaning: string, input: FormInput): string | null {
  const isAdjective = input.pos === "ADJ";
  // Eine Klammer mit Japanisch vorne bleibt vor der ganzen Übersetzung stehen
  const [, context = "", text] = /^(\([^()]*[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}][^()]*\) )?(.*)$/su.exec(meaning)!;
  let parts = splitTop(text);
  // "verraten, preisgeben können" meint beides
  if (!isAdjective && parts.length > 1 && / können$/.test(parts.at(-1)!)) parts = parts.map((part) => (part.endsWith(" können") ? part : `${part} können`));
  // "hilf mit!, helfen": der Ausruf passt nur zum Befehl
  const calls = parts.filter((part) => part.endsWith("!"));
  if (calls.length && input.grammar.includes("imperative") && !input.grammar.includes("negative")) return context + calls.join(", ");
  if (calls.length < parts.length) parts = parts.filter((part) => !part.endsWith("!"));
  let phrases = parts.map((part) => parsePhrase(part, isAdjective));
  // "trinken können, trinkbar": was sich nicht beugen lässt, fällt weg, solange das Verb nicht am Ende steht
  if (phrases.length > 1 && phrases.at(-1) === null) phrases = phrases.filter((phrase) => phrase !== null);
  // "ruhig, gemütlich sein" gehört zusammen
  if (!phrases.length || phrases.includes(null) || (isAdjective && parts.length > 1 && !phrases.at(-1)!.adjective)) phrases = [parsePhrase(parts.join(", "), isAdjective)];
  const inflect = (asPotential: boolean) =>
    phrases.map((phrase) => {
      const built = phrase && build(phrase, input, asPotential);
      return built && finish(built, input);
    });
  const { grammar } = input;
  const variants = grammar.includes("potentialPassive") && !grammar.includes("causative") ? [inflect(true), inflect(false)] : [inflect(false)];
  const texts = variants.filter((variant) => !variant.includes(null)).map((variant) => variant.join(", "));
  return texts.length ? context + [...new Set(texts)].join(" / ") : null;
}

/** Bedeutungen der Form. Gibt die Bedeutungen der Grundform zurück, wenn es nichts zu beugen gibt. */
export function germanFormMeanings(input: FormInput, meanings: readonly string[]): string[] {
  const { grammar, pos, baseForm, surface } = input;
  if (grammar.length === 0 || meanings.length === 0 || GRAMMATICAL.has(baseForm) || (pos !== "VERB" && pos !== "ADJ")) return [...meanings];
  if (pos === "VERB" && (COPULA.has(baseForm) || baseForm === "や")) return copula(input, meanings);
  // Höflich allein ändert nichts, auch nicht vor einem Nomen (静かな) oder als Adverb (静かに)
  if (grammar.every((tag) => ["polite", "attributive", "adverbial", "copula", "direction"].includes(tag))) return [...meanings];

  const exact: string[] = [];
  const inflected: string[] = [];
  for (const meaning of meanings) {
    const others = forOtherForm(meaning, baseForm);
    if (others.some((text) => text.includes(surface))) exact.push(meaning);
    else if (!others.length) inflected.push(inflectMeaning(meaning, input) ?? "");
  }
  let all = [...fixedExpression(input), ...exact, ...inflected].filter(Boolean);
  // Besser die Bedeutung einer anderen Form gebeugt als gar nicht
  if (!all.length) all = meanings.map((meaning) => inflectMeaning(meaning, input) ?? "").filter(Boolean);
  return all.length ? [...new Set(all)] : [...meanings];
}
