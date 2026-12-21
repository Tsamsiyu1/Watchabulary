import type { Morpheme } from "@libraz/suzume";

/**
 * Grammatik-Merkmale einer Form. Die IDs werden in der Datenbank
 * gespeichert, die Beschriftungen nur für die Anzeige verwendet.
 */
export const grammarLabels = {
  polite: "höflich",
  negative: "verneint",
  past: "Vergangenheit",
  teForm: "te-Form",
  progressive: "Verlaufsform (〜ている)",
  completive: "abgeschlossen / ungewollt (〜てしまう)",
  benefactiveReceive: "für mich / uns (〜てくれる)",
  benefactiveGive: "für jemand anderen (〜てあげる)",
  benefactiveGet: "etwas machen lassen / bekommen (〜てもらう)",
  passive: "Passiv",
  causative: "Kausativ (veranlassen, lassen)",
  desire: "möchte (〜たい)",
  volitional: "Volitional (lass uns / wohl)",
  conditional: "Konditional (〜ば)",
  imperative: "Imperativ",
  copula: "Kopula (だ / です)",
} as const;

export type GrammarTag = keyof typeof grammarLabels;

const AUX_TAGS: Record<string, GrammarTag | undefined> = {
  AUX_丁寧: "polite",
  AUX_丁寧断定: "polite",
  AUX_否定: "negative",
  AUX_否定古: "negative",
  AUX_過去: "past",
  AUX_継続: "progressive",
  AUX_完了: "completive",
  AUX_受身: "passive",
  AUX_使役: "causative",
  AUX_願望: "desire",
  AUX_意志: "volitional",
  AUX_断定: "copula",
};

const BENEFACTIVE: Record<string, GrammarTag> = {
  くれる: "benefactiveReceive",
  くださる: "benefactiveReceive",
  あげる: "benefactiveGive",
  やる: "benefactiveGive",
  もらう: "benefactiveGet",
  いただく: "benefactiveGet",
};

type GrammarToken = Pick<Morpheme, "surface" | "baseForm" | "pos" | "extendedPos">;

/**
 * Leitet die Grammatik-Merkmale einer zusammengesetzten Form ab,
 * z. B. 食べ + まし + た → ["polite", "past"].
 * Reihenfolge wie im Text, ohne Doppelte.
 */
export function describeGrammar(tokens: readonly GrammarToken[]): GrammarTag[] {
  const tags: GrammarTag[] = [];
  const add = (tag: GrammarTag | undefined) => {
    if (tag && !tags.includes(tag)) tags.push(tag);
  };

  const [head, ...rest] = tokens;
  if (!head) return tags;

  if (head.extendedPos.endsWith("_命令")) add("imperative");
  // Eine Form, die selbst mit だ/です beginnt (z. B. だった), ist eine Kopula.
  if (head.pos === "AUX") add(AUX_TAGS[head.extendedPos]);

  for (const [index, token] of rest.entries()) {
    const isLast = index === rest.length - 1;

    if (token.pos === "PARTICLE" && token.extendedPos === "PART_接続") {
      if (token.baseForm === "ば") add("conditional");
      else if (isLast && (token.surface === "て" || token.surface === "で")) add("teForm");
      continue;
    }

    if (token.extendedPos === "AUX_授受") {
      add(BENEFACTIVE[token.baseForm]);
      continue;
    }

    if (token.pos === "ADJ" && token.baseForm === "ない") {
      add("negative");
      continue;
    }

    add(AUX_TAGS[token.extendedPos]);
  }

  // Kopula nur dann anzeigen, wenn sonst nichts Aussagekräftiges da ist.
  if (tags.length > 1) {
    const copula = tags.indexOf("copula");
    if (copula !== -1) tags.splice(copula, 1);
  }

  return tags;
}

/** Lesbare Beschreibung, z. B. "höflich · Vergangenheit". */
export function formatGrammar(tags: readonly string[]): string {
  return tags
    .map((tag) => grammarLabels[tag as GrammarTag] ?? tag)
    .join(" · ");
}
