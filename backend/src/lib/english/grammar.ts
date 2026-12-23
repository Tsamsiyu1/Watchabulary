import { pastParticiple, pastTense } from "./conjugate.js";

/** Merkmale englischer Formen, gespeichert wie die japanischen (siehe lib/japanese/grammar.ts). */
export const englishGrammarLabels = {
  plural: "plural",
  thirdPerson: "he / she / it form",
  ingForm: "-ing form",
  simplePast: "simple past",
  pastParticiple: "past participle",
  pastOrParticiple: "simple past or past participle",
  comparative: "comparative",
  superlative: "superlative",
} as const;

export type EnglishGrammarTag = keyof typeof englishGrammarLabels;

const COMPARATIVES = new Set(["better", "worse", "more", "less", "further", "farther", "elder"]);
const SUPERLATIVES = new Set(["best", "worst", "most", "least", "furthest", "farthest", "eldest"]);

/** Grammatik einer Form, beide kleingeschrieben. Die Grundform selbst hat keine Merkmale. */
export function describeEnglishForm(surface: string, baseForm: string, pos: string): EnglishGrammarTag[] {
  if (surface === baseForm) return [];
  if (pos === "NOUN") return ["plural"];
  if (pos === "ADJ" || pos === "ADV") {
    if (COMPARATIVES.has(surface) || surface.endsWith("er")) return ["comparative"];
    return SUPERLATIVES.has(surface) || surface.endsWith("est") ? ["superlative"] : [];
  }
  if (pos !== "VERB") return [];
  if (/in[g']$/.test(surface)) return ["ingForm"];
  const past = pastTense(baseForm) === surface;
  const participle = pastParticiple(baseForm) === surface;
  if (past !== participle) return [past ? "simplePast" : "pastParticiple"];
  return !past && surface.endsWith("s") ? ["thirdPerson"] : ["pastOrParticiple"];
}
