import { MEANING_LANGUAGES, pickMeanings, type NativeLanguage } from "../languages.js";
import { pastParticiple, pastTense, presentParticiple } from "../lib/english/conjugate.js";

/**
 * Übersetzt eine Form statt nur ihrer Grundform: Aus "to do" und der Grammatik
 * von してくれません wird "won't do (for me)". Rein nach Regeln, von innen nach
 * außen, so wie die Endungen im Japanischen aneinanderhängen.
 */
export interface FormInput {
  surface: string;
  baseForm: string;
  pos: string;
  /** Merkmale aus lib/japanese/grammar.ts, in der Reihenfolge des Textes */
  grammar: readonly string[];
}

/** Verb und was dahinter steht (mit Leerzeichen). `can` steht für "be able to". */
interface Phrase {
  verb: string;
  rest: string;
  can?: boolean;
}

/** だ, です und ihre Kurzformen */
const COPULA = new Set(["だ", "です", "っす", "じゃ"]);

type Tense = "present" | "past";

const infinitive = (p: Phrase) => (p.can ? `be able to ${p.verb}${p.rest}` : `${p.verb}${p.rest}`);
const gerund = (p: Phrase) => (p.can ? `being able to ${p.verb}${p.rest}` : `${presentParticiple(p.verb)}${p.rest}`);
const participle = (p: Phrase) => `${pastParticiple(p.verb)}${p.rest}`;

function finite(p: Phrase, tense: Tense, negative: boolean, refuses = false): string {
  const past = tense === "past";
  if (p.can) return `${negative ? (past ? "couldn't" : "can't") : past ? "could" : "can"} ${p.verb}${p.rest}`;
  if (p.verb === "be") return `${negative ? (past ? "wasn't" : "isn't") : past ? "was" : "is"}${p.rest}`;
  if (p.verb === "have" && p.rest.startsWith(" been ")) {
    return `${negative ? (past ? "hadn't" : "hasn't") : past ? "had" : "has"}${p.rest}`;
  }
  if (negative) return `${past ? "didn't" : refuses ? "won't" : "don't"} ${p.verb}${p.rest}`;
  return past ? `${pastTense(p.verb)}${p.rest}` : `${p.verb}${p.rest}`;
}

/** 〜ている ist hier ein Zustand, den Englisch mit der einfachen Form ausdrückt: 知っている = know */
const STATIVE = new Set(["知る", "しる", "分かる", "わかる", "解る", "判る", "持つ", "もつ", "似る", "違う", "ちがう", "思う", "おもう", "信じる", "信ずる", "愛する"]);
/** 〜ている ist hier das Ergebnis einer Veränderung: 死んでいる = has died */
const RESULT = new Set(
  "死ぬ 来る くる 行く いく 落ちる 入る 出る なる 成る 帰る 着く 開く 閉まる 止まる 変わる 終わる 始まる 残る 消える 壊れる 割れる 決まる 起きる 倒れる 折れる 切れる 外れる 縮む 減る 増える 付く 汚れる 慣れる 疲れる 亡くなる 遅れる".split(" "),
);
/** Eher Grammatik als Vokabel, eine gebeugte Übersetzung ergäbe keinen Sinn */
const GRAMMATICAL = new Set(["よう", "みたい", "そう", "ふう", "こんな", "そんな", "あんな", "どんな"]);

/** Feste Wendungen, deren Bedeutung sich nicht aus den Teilen ergibt. */
function fixedExpression({ surface, baseForm, grammar }: FormInput): string[] {
  if (!grammar.includes("negative") || grammar.includes("past")) return [];
  if (["しれる", "知れる"].includes(baseForm)) return ["might; may (〜かもしれない)"];
  if (baseForm === "いける" || /^いか[んぬ]$/.test(surface)) return ["must not; no good (〜てはいけない)"];
  if (baseForm === "なる" && /^なら(ない|ねえ|ん|ぬ)$|^なりません$/.test(surface)) return ["must (〜なければならない)"];
  if (/^す[みい]ません$|^すまん$|^すまない$/.test(surface)) return ["I'm sorry; excuse me"];
  return [];
}

/** "to make (into)" → make, (into). null, wenn es kein Verb im Infinitiv ist. */
function parseGloss(gloss: string): Phrase | null {
  const able = /^to be able to ([a-z]+)(?=$|[ (,])(.*)$/.exec(gloss);
  if (able) return { verb: able[1], rest: able[2], can: true };
  const match = /^to ([a-z]+)(?=$|[ (,])(.*)$/.exec(gloss);
  // "to not finish", "to completely forget": erstes Wort ist nicht das Verb
  if (!match || match[1] === "not" || (/ly$/.test(match[1]) && !["fly", "rely", "apply", "reply", "supply", "comply", "imply", "multiply", "bully", "rally", "ally"].includes(match[1]))) return null;
  return { verb: match[1], rest: match[2] };
}

const WRAPPERS = new Set([
  "causative", "passive", "potentialPassive", "potential", "progressive", "resultative", "completive", "try", "prepare", "desire",
  "benefactiveReceive", "benefactiveGive", "benefactiveGet",
]);

/** Hängt die Endungen von innen nach außen an. */
function build(start: Phrase, input: FormInput, asPotential: boolean): Phrase {
  let p = start;
  const steps = input.grammar.filter((tag) => WRAPPERS.has(tag) || tag === "request");
  steps.forEach((tag, index) => {
    const next = steps[index + 1];
    const previous = steps[index - 1];
    switch (tag) {
      case "causative":
        if (next === "benefactiveGet") p = { verb: "be", rest: ` allowed to ${infinitive(p)}` };
        else if (next === "passive" || next === "potentialPassive") p = { verb: "make", rest: ` to ${infinitive(p)}` };
        else if (next === "benefactiveReceive" || next === "request") p = { verb: "let", rest: ` (me) ${infinitive(p)}` };
        else if (next === "benefactiveGive") p = { verb: "let", rest: ` (someone) ${infinitive(p)}` };
        else p = { verb: "make", rest: ` (someone) ${infinitive(p)}` };
        break;
      case "potential":
        if (!p.can) p = { ...p, can: true };
        break;
      case "potentialPassive":
      case "passive":
        if (tag === "potentialPassive" && asPotential) p = p.can ? p : { ...p, can: true };
        else p = { verb: "be", rest: ` ${participle(p)}` };
        break;
      case "progressive":
        // Nur direkt am Verb, 殺されている ist wieder ein Verlauf bzw. Zustand
        if (p.can || previous === "completive" || (index === 0 && STATIVE.has(input.baseForm))) break;
        if (input.grammar.includes("imperative") || next === "request") {
          p = { verb: "keep", rest: ` ${gerund(p)}` };
          break;
        }
        if (index === 0 && p.verb === "be") break;
        if (previous === "passive" || previous === "potentialPassive") p = { verb: "be", rest: ` being${p.rest}` };
        else if (index === 0 && RESULT.has(input.baseForm)) p = { verb: "be", rest: `\u0000${participle(p)}` };
        else p = { verb: "be", rest: ` ${gerund(p)}` };
        break;
      case "resultative":
        p = { verb: "have", rest: ` been ${participle(p)}` };
        break;
      case "completive":
        // "let's end up writing" will niemand sagen
        if (input.grammar.includes("volitional") || input.grammar.includes("imperative")) break;
        p = { verb: "end", rest: ` up ${gerund(p)}` };
        break;
      case "try":
        p = { verb: "try", rest: ` ${gerund(p)}` };
        break;
      case "prepare":
        p = { ...p, rest: `${p.rest} (in advance)` };
        break;
      case "desire":
        p = { verb: "want", rest: ` to ${infinitive(p)}` };
        break;
      case "benefactiveReceive":
        if (previous !== "causative") p = { ...p, rest: `${p.rest} (for me)` };
        break;
      case "benefactiveGive":
        if (previous !== "causative") p = { ...p, rest: `${p.rest} (for someone)` };
        break;
      case "benefactiveGet":
        if (previous !== "causative") p = { verb: "have", rest: ` (someone) ${infinitive(p)}` };
        break;
    }
  });
  return p;
}

/** Setzt Zeit, Verneinung und Satzart. */
function finish(p: Phrase, { surface, pos, grammar }: FormInput): string {
  const has = (tag: string) => grammar.includes(tag);
  const negative = has("negative");
  const tense: Tense = has("past") ? "past" : "present";
  const refuses = has("benefactiveReceive");
  // Ergebniszustand: "has died" statt "is died" (Platzhalter aus build)
  const result = p.rest.startsWith("\u0000");
  const phrase: Phrase = result ? { verb: "have", rest: ` ${p.rest.slice(1)}` } : p;
  const say = (t: Tense = tense, n = negative) =>
    result
      ? `${n ? (t === "past" ? "hadn't" : "hasn't") : t === "past" ? "had" : "has"}${phrase.rest}`
      : finite(phrase, t, n, refuses);

  if (has("request")) return `please ${negative ? "don't " : ""}${infinitive(phrase)}`;
  // 待てる ist als Befehl 待て: "wait!", nicht "be able to wait!"
  if (has("imperative") && phrase.can) return `${negative ? "don't " : ""}${phrase.verb}${phrase.rest}!`;
  if (has("imperative")) return `${negative ? "don't " : ""}${infinitive(phrase)}!`;
  if (has("volitional")) return `let's ${infinitive(phrase)} / I'll ${infinitive(phrase)}`;
  if (has("conditional")) {
    // なきゃ, なくちゃ: der Rest des Satzes (…だめだ) fällt weg
    if (negative && /(なきゃ|にゃ|なくちゃ)$/.test(surface)) return `have to ${infinitive(phrase)}`;
    return `if … ${say("present")}`;
  }
  if (negative && /(ないで|ねえで|ず|ずに)$/.test(surface)) return `without ${gerund(phrase)}`;
  if (has("teForm")) return `${say()} and …`;
  if (has("stem")) return `${infinitive(phrase)} (and …)`;

  let text = say();
  // ます allein ist Gegenwart oder Zukunft
  if (pos === "VERB" && has("polite") && phrase.verb !== "be" && grammar.every((tag) => ["polite", "prepare", "direction", "benefactiveReceive", "benefactiveGive"].includes(tag))) {
    text = `${text} / will ${infinitive(phrase)}`;
  }
  if (has("hearsay")) text = `apparently ${text}`;
  if (has("conjecture")) text = `probably ${text}`;
  if (has("confirmation")) text = `${text}, right?`;
  return text;
}

/** simple → simply. Nur bei Wörtern, die sicher Adjektive sind. */
function adverb(gloss: string): string {
  if (!/^[a-z]+(able|ible|al|ful|ous|ive|ic|ent|ant|less|ect|ure|ple|ain|iet|est|ate|asy|appy)$/.test(gloss)) return gloss;
  if (gloss.endsWith("le")) return `${gloss.slice(0, -1)}y`;
  if (gloss.endsWith("ic")) return `${gloss}ally`;
  if (gloss.endsWith("y")) return `${gloss.slice(0, -1)}ily`;
  return `${gloss}ly`;
}

/** Bedeutungen der Form. Gibt die Bedeutungen der Grundform zurück, wenn es nichts zu beugen gibt. */
export function formMeanings(input: FormInput, meanings: readonly string[]): string[] {
  const { grammar, pos, baseForm } = input;
  if (grammar.length === 0 || meanings.length === 0 || GRAMMATICAL.has(baseForm)) return [...meanings];

  const has = (tag: string) => grammar.includes(tag);
  let result: string[];
  if (pos === "ADJ") {
    if (has("adverbial")) result = has("polite") ? [...meanings] : meanings.map((m) => (/に$/.test(input.surface) ? adverb(m) : m));
    else if (has("attributive")) result = [...meanings];
    else if (["ない", "無い"].includes(baseForm)) {
      // "was nonexistent" sagt niemand: なかった = wasn't there, didn't have
      const negated = { ...input, grammar: [...grammar.filter((tag) => tag !== "negative"), "negative"] };
      result = [finish({ verb: "be", rest: " there" }, negated), finish({ verb: "have", rest: "" }, negated)];
    } else result = meanings.map((m) => finish({ verb: "be", rest: ` ${m}` }, input));
  } else if (pos === "VERB") {
    const isCopula = COPULA.has(baseForm);
    // な, に, で, じゃ: für sich allein nur Bindeglieder
    if (isCopula && grammar.every((tag) => ["copula", "attributive", "adverbial", "stem", "teForm"].includes(tag))) return [...meanings];
    result = meanings.flatMap((meaning) => {
      const phrase = isCopula ? (/^(be|is)$/.test(meaning) || meaning === "to be" ? { verb: "be", rest: "" } : null) : parseGloss(meaning);
      if (!phrase) return [];
      // "is been aware" gibt es nicht
      const noPassive = phrase.verb === "be" || phrase.verb === "become";
      if (has("passive") && !has("causative") && noPassive) return [];
      if (!has("potentialPassive")) return [finish(build(phrase, input, false), input)];
      const canOnly = has("progressive") && grammar.indexOf("progressive") < grammar.indexOf("potentialPassive");
      const passiveOnly = has("causative");
      const can = finish(build(phrase, input, true), input);
      const passive = finish(build(phrase, input, false), input);
      return [canOnly || noPassive ? can : passiveOnly ? passive : `${can} / ${passive}`];
    });
  } else {
    return [...meanings];
  }

  const all = [...new Set([...fixedExpression(input), ...result])];
  return all.length ? all : [...meanings];
}

/** Was germanCopula ausdrücken kann. Andere Merkmale lassen die Bedeutung, wie sie ist. */
const GERMAN_TAGS = new Set(["negative", "past", "polite", "copula", "conjecture", "hearsay", "conditional", "teForm"]);

/**
 * だ auf Deutsch: Ohne das stünde bei じゃない "ist", also das Gegenteil. Andere Wörter bleiben auf Deutsch
 * bei der Grundform. Gibt die Bedeutungen unverändert zurück, wenn keine davon "sein" ist.
 */
function germanCopula({ baseForm, pos, grammar }: FormInput, meanings: readonly string[]): string[] {
  const has = (tag: string) => grammar.includes(tag);
  const changes = ["negative", "past", "conjecture", "hearsay", "conditional"].some(has);
  if (pos !== "VERB" || !COPULA.has(baseForm) || !changes || !grammar.every((tag) => GERMAN_TAGS.has(tag))) return [...meanings];
  if (!meanings.some((meaning) => /^(sein|ist|sind|bin|bist)(?=$|[ ,;(])/.test(meaning))) return [...meanings];

  const extras = [has("hearsay") && "anscheinend", has("conjecture") && "wohl", has("negative") && "nicht"].filter(Boolean);
  return (has("past") ? ["war", "waren"] : ["ist", "sind"]).map((verb) => {
    if (has("conditional")) return ["wenn …", ...extras, verb].join(" ");
    return [verb, ...extras, ...(has("teForm") ? ["und …"] : [])].join(" ");
  });
}

/** Zeigt pickMeanings hier englische Bedeutungen? */
const isEnglish = (all: readonly { language: string }[], native: NativeLanguage): boolean =>
  all.some((m) => m.language === MEANING_LANGUAGES.en) && (native === "en" || !all.some((m) => m.language === MEANING_LANGUAGES[native]));

/** Bedeutungen einer japanischen Form in der eigenen Sprache, gebeugt, soweit die Regeln das können. */
export function nativeFormMeanings(input: FormInput, all: readonly { language: string; meaning: string }[], native: NativeLanguage): string[] {
  const base = pickMeanings(all, native);
  if (isEnglish(all, native)) return formMeanings(input, base);
  return native === "de" ? germanCopula(input, base) : base;
}
