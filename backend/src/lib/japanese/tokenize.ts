import { createRequire } from "node:module";

import { describeGrammar, isTeParticle, type GrammarTag } from "./grammar.js";

type LinderaModule = typeof import("lindera-wasm-unidic-nodejs");
type LinderaTokenizer = ReturnType<InstanceType<LinderaModule["TokenizerBuilder"]>["build"]>;

/**
 * Ein Wort aus der UniDic-Analyse (Short Unit Word).
 * Feldreihenfolge von UniDic: pos1-4, cType, cForm, lForm, lemma, orth,
 * pron, orthBase, pronBase, goshu, ...
 */
export interface Token {
  surface: string;
  /** Wortart grob, z. B. 動詞, 名詞, 助動詞 */
  pos1: string;
  /** Wortart fein, z. B. 非自立可能, 固有名詞, 接続助詞 */
  pos2: string;
  pos3: string;
  /** Konjugationsklasse, z. B. 五段-カ行 */
  cType: string;
  /** Konjugationsform, z. B. 連用形-一般 */
  cForm: string;
  /** Lemma laut UniDic, z. B. 為る, 呉れる */
  lemma: string;
  /** Grundform in der Schreibung des Textes, z. B. する, くれる */
  baseForm: string;
  /** Lesung des Lemmas in Hiragana, z. B. たべる */
  lemmaReading: string | null;
  /** Aussprache der Form in Katakana, lange Vokale als ー, z. B. オコナワ, キョー */
  pronunciation: string;
  isUnknown: boolean;
  /** UTF-16-Offsets im Eingabetext */
  start: number;
  end: number;
}

/** Eine Lerneinheit: eine Grundform plus ihre konkrete Form im Text. */
export interface LearningUnit {
  /** Form im Text, z. B. 食べました */
  surface: string;
  /** Grundform, z. B. 食べる */
  baseForm: string;
  /** Übliche Schreibung laut UniDic, z. B. 居る zu いる, null bei zusammengesetzten Wörtern */
  dictionaryForm: string | null;
  /** Lesung der Grundform in Hiragana, null bei reinen Kana-Wörtern */
  reading: string | null;
  pos: string;
  /** Grammatik der Form, z. B. ["polite", "past"] */
  grammar: GrammarTag[];
  /** UTF-16-Offsets in `TokenizedText.text` */
  start: number;
  end: number;
  tokens: Token[];
}

/** Lesung über einem Textstück mit Kanji */
export interface FuriganaPart {
  /** UTF-16-Offsets im Text */
  start: number;
  end: number;
  /** Lesung in Hiragana, samt der Kana im Textstück: 食べ → たべ */
  reading: string;
}

export interface TokenizedText {
  /** Text, auf den sich `start`/`end` beziehen (unverändert) */
  text: string;
  units: LearningUnit[];
}

const POS_MAP: Record<string, string> = {
  名詞: "NOUN",
  代名詞: "PRON",
  動詞: "VERB",
  形容詞: "ADJ",
  形状詞: "ADJ",
  副詞: "ADV",
  助詞: "PARTICLE",
  助動詞: "AUX",
  接続詞: "CONJ",
  連体詞: "DET",
  接頭辞: "PREFIX",
  接尾辞: "SUFFIX",
  感動詞: "INTJ",
  補助記号: "SYMBOL",
  記号: "SYMBOL",
  空白: "SYMBOL",
};

/** Wortarten ohne eigenen Lerninhalt. */
const SKIPPED_POS = new Set(["SYMBOL", "OTHER"]);

/** Nur Zahlen, lateinische Buchstaben oder Satzzeichen, z. B. "1", "A", "10". */
const NON_JAPANESE = /^[\p{N}\p{P}\p{S}\p{Script=Latin}\s]+$/u;

const HAS_KANJI = /\p{Script=Han}/u;

/** Verben, die nach て/で als Hilfsverb an die Form gehängt werden. */
const AUXILIARY_VERBS = new Set([
  "いる", "居る", "ある", "有る", "しまう", "仕舞う", "ちゃう", "じゃう",
  "くれる", "呉れる", "くださる", "下さる", "あげる", "上げる", "やる", "遣る",
  "もらう", "貰う", "いただく", "頂く", "みる", "見る", "いく", "行く",
  "くる", "来る", "おく", "置く",
]);

const toHiragana = (text: string) =>
  text.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const field = (value: string | undefined) => (value && value !== "*" ? value : "");

export class Tokenizer {
  private constructor(private readonly lindera: LinderaTokenizer) {}

  static async create(): Promise<Tokenizer> {
    const { TokenizerBuilder } = createRequire(import.meta.url)(
      "lindera-wasm-unidic-nodejs",
    ) as LinderaModule;
    const builder = new TokenizerBuilder();
    builder.setDictionary("embedded://unidic");
    builder.setMode("normal");
    return new Tokenizer(builder.build());
  }

  /** Rohe UniDic-Wörter mit UTF-16-Offsets. */
  analyze(text: string): Token[] {
    const byteToUtf16 = utf8ToUtf16Offsets(text);

    return this.lindera.tokenize(text).map((raw) => {
      const { surface, details, byteStart, byteEnd, isUnknown } = raw.toJSON() as {
        surface: string;
        details: string[];
        byteStart: number;
        byteEnd: number;
        isUnknown: boolean;
      };
      raw.free();

      const [pos1, pos2, pos3, , cType, cForm, lForm, lemma, , pron, orthBase] = details;
      const baseForm = field(orthBase) || surface;
      // UniDic hängt bei Fremdwörtern die Herkunft an: パン-pao
      const cleanLemma = field(lemma).replace(/-[a-zA-Z]+$/, "") || baseForm;

      return {
        surface,
        pos1: field(pos1),
        pos2: field(pos2),
        pos3: field(pos3),
        cType: field(cType),
        cForm: field(cForm),
        lemma: cleanLemma,
        baseForm,
        lemmaReading: field(lForm) ? toHiragana(lForm) : null,
        pronunciation: field(pron),
        isUnknown,
        start: byteToUtf16[byteStart],
        end: byteToUtf16[byteEnd],
      };
    });
  }

  /**
   * Zerlegt einen Text in Lerneinheiten:
   * - Hilfsverben und Endungen hängen an der Verb-/Adjektivform (食べ+まし+た)
   * - Hilfsverben nach て/で ebenso (食べ+て+いる, 見+て+みる)
   * - お/ご vor einem Nomen und 様 dahinter bilden ein Wort (お客様)
   */
  tokenize(text: string): TokenizedText {
    const groups: { pos: string; tokens: Token[] }[] = [];

    for (const token of this.analyze(text)) {
      const previous = groups[groups.length - 1];
      const pos = POS_MAP[token.pos1] ?? "OTHER";

      if (previous && shouldAttach(token, previous)) {
        previous.tokens.push(token);
        continue;
      }

      // Präfix (お, ご) wird mit dem folgenden Nomen verbunden.
      if (previous?.pos === "PREFIX" && pos === "NOUN") {
        previous.pos = "NOUN";
        previous.tokens.push(token);
        continue;
      }

      groups.push({ pos: pos === "AUX" ? "VERB" : pos, tokens: [token] });
    }

    const units = groups
      .map(({ pos, tokens }): LearningUnit => {
        const first = tokens[0];
        const last = tokens[tokens.length - 1];
        const surface = text.slice(first.start, last.end);
        const isCompound = pos === "NOUN" && tokens.length > 1;

        const baseForm = isCompound ? surface : first.baseForm;
        const reading = isCompound
          ? tokens.map((t) => t.lemmaReading ?? t.surface).join("")
          : potentialReading(first);

        return {
          surface,
          baseForm,
          dictionaryForm: isCompound ? null : first.lemma,
          // Furigana nur, wenn die Grundform Kanji enthält
          reading: HAS_KANJI.test(baseForm) ? reading : null,
          pos,
          grammar: isCompound ? [] : describeGrammar(tokens),
          start: first.start,
          end: last.end,
          tokens,
        };
      })
      .filter((unit) => !SKIPPED_POS.has(unit.pos) && !NON_JAPANESE.test(unit.surface));

    return { text, units };
  }

  /** Lesungen für alle Wörter mit Kanji, so wie sie im Satz stehen. */
  furigana(text: string): FuriganaPart[] {
    return this.analyze(text).flatMap((token, i, all) => {
      const reading = HAS_KANJI.test(token.surface) ? surfaceReading(token, all[i + 1]) : null;
      return reading ? [{ start: token.start, end: token.end, reading }] : [];
    });
  }

  close() {
    this.lindera.free();
  }
}

/** UniDic nennt hier die förmliche Lesung, in Serien ist fast immer die andere gemeint. */
const COMMON_READINGS: Record<string, string> = { 私: "わたし", 明日: "あした" };

/** Davor heißt 何 なに, UniDic nimmt immer なん (何で, 何の, 何人) */
const NANI_BEFORE = new Set(["を", "が", "も", "か", "から", "に"]);

/**
 * Lesung der Form im Text. UniDic liefert dafür nur die Aussprache (キョー, ツズキ). Die Schreibweise kommt aus
 * der Lesung des Lemmas (キョウ, ツヅク), die am Anfang übereinstimmt, und am Ende aus den Kana der Form (行こう).
 */
function surfaceReading({ surface, pronunciation, lemmaReading }: Token, next?: Token): string | null {
  if (surface === "何" && NANI_BEFORE.has(next?.surface ?? "")) return "なに";
  if (COMMON_READINGS[surface]) return COMMON_READINGS[surface];
  if (!pronunciation) return lemmaReading;
  const lemma = [...(lemmaReading ?? "")];
  const form = [...toHiragana(surface)];
  const spoken = [...toHiragana(pronunciation)];
  return spoken
    .map((char, i) => {
      const ending = form[form.length - spoken.length + i];
      if (char === "ー" && "あいうえお".includes(ending || "-")) return ending;
      const written = lemma[i];
      const same =
        (char === "ー" && "あいうえお".includes(written || "-")) ||
        (char === "ず" && written === "づ") ||
        (char === "じ" && written === "ぢ") ||
        // 言う wird ユー gesprochen
        (i === 0 && char === "ゆ" && written === "い");
      return same ? written : char;
    })
    .join("");
}

const U_ROW = "うくぐすつぬぶむる";
const E_ROW = "えけげせてねべめれ";

/** Ist `form` die Möglichkeitsform von `verb`? 待てる zu 待つ, つかめる zu 掴む */
export function isPotentialOf(form: string, verb: string): boolean {
  const row = U_ROW.indexOf(verb.at(-1) ?? "");
  return row !== -1 && form !== verb && form.endsWith(`${E_ROW[row]}る`);
}

/** UniDic gibt zu 待てる die Lesung von 待つ an. */
function potentialReading({ baseForm, lemma, lemmaReading, cType }: Token): string | null {
  if (!lemmaReading || !cType.startsWith("下一段") || !isPotentialOf(baseForm, lemma)) return lemmaReading;
  const row = U_ROW.indexOf(lemmaReading.at(-1)!);
  return row === -1 ? lemmaReading : `${lemmaReading.slice(0, -1)}${E_ROW[row]}る`;
}

function shouldAttach(token: Token, previous: { pos: string; tokens: Token[] }): boolean {
  const last = previous.tokens[previous.tokens.length - 1];
  const isPredicate = previous.pos === "VERB" || previous.pos === "ADJ";

  // 様/さま nach einem normalen Nomen: お客様
  if (
    previous.pos === "NOUN" &&
    token.pos1 === "接尾辞" &&
    (token.baseForm === "様" || token.baseForm === "さま") &&
    last.pos2 === "普通名詞"
  ) {
    return true;
  }

  if (!isPredicate) return false;

  // Hilfsverben: ます, た, ない, れる, せる, たい, だ, ...
  if (token.pos1 === "助動詞") return true;

  // Verbindendes て/で/ば
  if (token.pos1 === "助詞" && token.pos2 === "接続助詞" && ["て", "で", "ば"].includes(token.surface)) {
    return true;
  }

  // Hilfsverben nach て/で: いる, しまう, くれる, みる, ...
  if (
    token.pos1 === "動詞" &&
    token.pos2 === "非自立可能" &&
    isTeParticle(last) &&
    (AUXILIARY_VERBS.has(token.baseForm) || AUXILIARY_VERBS.has(token.lemma))
  ) {
    return true;
  }

  // Verneinung als Adjektiv: 高く+ない, 行き+たく+ない
  return (
    token.pos1 === "形容詞" &&
    token.pos2 === "非自立可能" &&
    token.baseForm === "ない" &&
    last.cForm.startsWith("連用形")
  );
}

/** Tabelle: UTF-8-Byte-Offset → UTF-16-Offset (für Lindera-Positionen). */
function utf8ToUtf16Offsets(text: string): number[] {
  const table: number[] = [0];
  let utf16 = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char, "utf8");
    utf16 += char.length;
    for (let i = 1; i < bytes; i++) table.push(Number.NaN);
    table.push(utf16);
  }
  return table;
}
