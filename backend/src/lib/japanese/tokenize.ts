import { Suzume, type Morpheme } from "@libraz/suzume";

import { describeGrammar, type GrammarTag } from "./grammar.js";

export type Token = Morpheme;

/** Eine Lerneinheit: eine Grundform plus ihre konkrete Form im Text. */
export interface LearningUnit {
  /** Form im Text, z. B. 食べました */
  surface: string;
  /** Grundform, z. B. 食べる */
  baseForm: string;
  pos: string;
  /** Grammatik der Form, z. B. ["polite", "past"] */
  grammar: GrammarTag[];
  /** UTF-16-Offsets in `TokenizedText.text` */
  start: number;
  end: number;
  tokens: Token[];
}

export interface TokenizedText {
  /** Text, auf den sich `start`/`end` beziehen */
  text: string;
  units: LearningUnit[];
}

/** Wortarten ohne eigenen Lerninhalt. */
const SKIPPED_POS = new Set(["OTHER", "SYMBOL"]);

/** Nur Zahlen, lateinische Buchstaben oder Satzzeichen, z. B. "1", "A", "10". */
const NON_JAPANESE = /^[\p{N}\p{P}\p{S}\p{Script=Latin}\s]+$/u;

export class Tokenizer {
  private constructor(private readonly suzume: Suzume) {}

  static async create(): Promise<Tokenizer> {
    return new Tokenizer(await Suzume.create());
  }

  /**
   * Zerlegt einen Text in Lerneinheiten. Hilfsverben und Endungen werden
   * an das vorherige Verb/Adjektiv gehängt, z. B. 食べ + まし + た.
   */
  tokenize(input: string): TokenizedText {
    const { normalizedText, morphemes } = this.suzume.analyzeWithNormalizedText(input);

    // Suzume normalisiert z. B. ？ zu ?. Solange die Länge gleich bleibt,
    // passen die Offsets auch auf den Originaltext, und der bleibt erhalten.
    const text = normalizedText.length === input.length ? input : normalizedText;

    const groups: { pos: string; tokens: Token[] }[] = [];

    for (const token of morphemes) {
      const previous = groups[groups.length - 1];

      if (previous && shouldAttach(token, previous)) {
        previous.tokens.push(token);
        continue;
      }

      groups.push({
        pos: token.pos === "AUX" ? "VERB" : token.pos,
        tokens: [token],
      });
    }

    const units = groups
      .map(({ pos, tokens }): LearningUnit => {
        const first = tokens[0];
        const last = tokens[tokens.length - 1];
        return {
          surface: text.slice(first.startUtf16, last.endUtf16),
          baseForm: first.baseForm,
          pos,
          grammar: describeGrammar(tokens),
          start: first.startUtf16,
          end: last.endUtf16,
          tokens,
        };
      })
      .filter((unit) => !SKIPPED_POS.has(unit.pos) && !NON_JAPANESE.test(unit.surface));

    return { text, units };
  }

  close() {
    this.suzume.destroy();
  }
}

function shouldAttach(token: Token, previous: { pos: string; tokens: Token[] }): boolean {
  const head = previous.tokens[0];

  // Verbindendes て/で/ば an die vorherige Verbform hängen.
  if (token.pos === "PARTICLE" && token.extendedPos === "PART_接続" && previous.pos === "VERB") {
    return true;
  }

  // は an eine Kopula wie で hängen (では).
  if (
    token.pos === "PARTICLE" &&
    token.extendedPos === "PART_係" &&
    previous.pos === "VERB" &&
    head.baseForm === "だ"
  ) {
    return true;
  }

  const afterVerbOrAdj = previous.pos === "VERB" || previous.pos === "ADJ";

  // Verneinung ない wird je nach Kontext als Adjektiv erkannt
  // (高く + なかっ + た, 行き + たく + ない). Dann gehört sie zur Form davor.
  if (token.pos === "ADJ" && token.baseForm === "ない" && afterVerbOrAdj) {
    const last = previous.tokens[previous.tokens.length - 1];
    return last.extendedPos.endsWith("_連用") || last.pos === "AUX";
  }

  // Hilfsverben an Verb- oder Adjektivform hängen.
  return token.pos === "AUX" && afterVerbOrAdj;
}
