import { Suzume } from "@libraz/suzume";
import {initJmdict, lookupWord, closeJmdict} from "./jmdict.ts";

export interface Token {
  surface: string;
  pos: string;
  baseForm: string;
  posJa: string;
  conjType: string | null;
  conjForm: string | null;
  extendedPos: string;
  start: number;
  end: number;
  startUtf16: number;
  endUtf16: number;
  isUserDict: boolean;
  isFormalNoun: boolean;
  isLowInfo: boolean;
  isUnknown: boolean;
  isFromDictionary: boolean;
  score: number;
}

export interface LearningUnit {
  surface: string;
  baseForm: string;
  pos: string;
  tokens: Token[];
}

let suzume: Suzume;

export async function initTokenizer() {
  suzume = await Suzume.create();
}

export function tokenize(text: string): LearningUnit[] {
  if (!suzume) {
    throw new Error(
      "Tokenizer has not been initialized. Call initTokenizer() first.",
    );
  }

  const tokens = suzume.analyze(text);
  const units: LearningUnit[] = [];

  for (const token of tokens) {
    const previous = units[units.length - 1];

    // Verbindendes て/で an die vorherige Verbform anhängen.
    if (
      token.pos === "PARTICLE" &&
      token.extendedPos === "PART_接続" &&
      previous?.pos === "VERB"
    ) {
      previous.surface += token.surface;
      previous.tokens.push(token);
      continue;
    }

    // は an eine vorausgehende Kopula wie で anhängen.
    if (
      token.pos === "PARTICLE" &&
      token.extendedPos === "PART_係" &&
      previous?.pos === "VERB" &&
      previous.baseForm === "だ"
    ) {
      previous.surface += token.surface;
      previous.tokens.push(token);
      continue;
    }

    // Grammatische Hilfsformen an die vorherige Verb- oder
    // Adjektivform anhängen, z. B. 食べ + まし + た.
    if (
      token.pos === "AUX" &&
      previous &&
      (previous.pos === "VERB" || previous.pos === "ADJ")
    ) {
      previous.surface += token.surface;
      previous.tokens.push(token);
      continue;
    }

    // Andernfalls beginnt eine neue Lernform.
    units.push({
      surface: token.surface,
      baseForm: token.baseForm,
      pos: token.pos === "AUX" ? "VERB" : token.pos,
      tokens: [token],
    });
  }/*
  // Diese AUX-Typen sind grammatische Endungen, die an
  // die vorhergehende Lernform angehängt werden.
  const attachedAuxTypes = new Set([
    "AUX_丁寧",
    "AUX_否定",
    "AUX_否定古",
    "AUX_過去",
    "AUX_丁寧断定",
  ]);

  for (const token of tokens) {
    const previous = units[units.length - 1];

    // Verbindendes て/で an die vorherige Verbform anhängen.
    if (
      token.pos === "PARTICLE" &&
      token.extendedPos === "PART_接続" &&
      previous?.pos === "VERB"
    ) {
      previous.surface += token.surface;
      previous.tokens.push(token);
      continue;
    }

    // Grammatische AUX-Endungen an die vorherige Lernform hängen.
    if (
      token.pos === "AUX" &&
      attachedAuxTypes.has(token.extendedPos) &&
      previous
    ) {
      previous.surface += token.surface;
      previous.tokens.push(token);
      continue;
    }

    // Verben und eigenständige Hilfsverben bilden jeweils
    // eine eigene Lernform mit ihrer jeweiligen Grundform.
    units.push({
      surface: token.surface,
      baseForm: token.baseForm,
      pos: token.pos === "AUX" ? "VERB" : token.pos,
      tokens: [token],
    });
  }
*/
  return units;
}

export function closeTokenizer() {
  if (suzume) {
    suzume.destroy();
    suzume = undefined as unknown as Suzume;
  }
}
