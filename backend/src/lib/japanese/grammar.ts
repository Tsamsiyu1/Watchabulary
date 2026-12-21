import type { Token } from "./tokenize.js";

/**
 * Grammatik-Merkmale einer Form. Die IDs werden in der Datenbank
 * gespeichert, die Beschriftungen nur für die Anzeige verwendet.
 */
export const grammarLabels = {
  polite: "höflich",
  negative: "verneint",
  past: "Vergangenheit",
  teForm: "te-Form",
  progressive: "Verlaufsform / Zustand (〜ている)",
  completive: "abgeschlossen / ungewollt (〜てしまう)",
  benefactiveReceive: "für mich / uns (〜てくれる)",
  benefactiveGive: "für jemand anderen (〜てあげる)",
  benefactiveGet: "machen lassen / bekommen (〜てもらう)",
  request: "Bitte (〜てください)",
  try: "ausprobieren (〜てみる)",
  prepare: "im Voraus / so lassen (〜ておく)",
  direction: "Richtung / Veränderung (〜ていく / 〜てくる)",
  passive: "Passiv / Potential (〜れる / 〜られる)",
  causative: "Kausativ (veranlassen, lassen)",
  desire: "möchte (〜たい)",
  volitional: "Volitional (lass uns / wohl)",
  conditional: "Konditional (〜ば / 〜たら)",
  imperative: "Imperativ",
  copula: "Kopula (だ / です)",
} as const;

export type GrammarTag = keyof typeof grammarLabels;

/** Hilfsverben (助動詞) nach ihrer Grundform. */
const AUX_TAGS: Record<string, GrammarTag> = {
  ます: "polite",
  です: "polite",
  ない: "negative",
  ず: "negative",
  ぬ: "negative",
  ん: "negative",
  た: "past",
  だ: "copula",
  れる: "passive",
  られる: "passive",
  せる: "causative",
  させる: "causative",
  たい: "desire",
  う: "volitional",
  よう: "volitional",
  ちゃう: "completive",
  じゃう: "completive",
};

/** Hilfsverben nach て/で. */
const TE_AUX_TAGS: Record<string, GrammarTag> = {
  いる: "progressive",
  居る: "progressive",
  ある: "progressive",
  しまう: "completive",
  仕舞う: "completive",
  ちゃう: "completive",
  じゃう: "completive",
  くれる: "benefactiveReceive",
  呉れる: "benefactiveReceive",
  くださる: "benefactiveReceive",
  下さる: "benefactiveReceive",
  あげる: "benefactiveGive",
  上げる: "benefactiveGive",
  やる: "benefactiveGive",
  遣る: "benefactiveGive",
  もらう: "benefactiveGet",
  貰う: "benefactiveGet",
  いただく: "benefactiveGet",
  頂く: "benefactiveGet",
  みる: "try",
  見る: "try",
  おく: "prepare",
  置く: "prepare",
  いく: "direction",
  行く: "direction",
  くる: "direction",
  来る: "direction",
};

/** て/で als Verbindungspartikel (nicht die Kopula で wie in である). */
export function isTeParticle(token: Pick<Token, "surface" | "pos1">): boolean {
  return token.pos1 === "助詞" && (token.surface === "て" || token.surface === "で");
}

type GrammarToken = Pick<Token, "surface" | "pos1" | "pos2" | "cForm" | "baseForm" | "lemma">;

const lookup = <T>(table: Record<string, T>, token: GrammarToken): T | undefined =>
  table[token.baseForm] ?? table[token.lemma];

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

  if (head.cForm.startsWith("命令形")) add("imperative");
  if (head.cForm.startsWith("意志推量形")) add("volitional");
  // Eine Form, die selbst mit einem Hilfsverb beginnt (だった), z. B. Kopula
  if (head.pos1 === "助動詞") add(lookup(AUX_TAGS, head));

  for (const [index, token] of rest.entries()) {
    const previous = tokens[index];
    const isLast = index === rest.length - 1;

    if (token.pos1 === "助詞" && token.pos2 === "接続助詞") {
      if (token.surface === "ば") add("conditional");
      else if (isLast) add("teForm");
      continue;
    }

    if (token.pos1 === "動詞" && isTeParticle(previous)) {
      const tag = lookup(TE_AUX_TAGS, token);
      // ください / くださいませ = Bitte
      add(tag === "benefactiveReceive" && token.cForm.startsWith("命令形") ? "request" : tag);
      continue;
    }

    if (token.pos1 === "形容詞" && token.baseForm === "ない") {
      add("negative");
      continue;
    }

    if (token.pos1 === "助動詞") {
      // たら ist die Konditionalform von た
      if (lookup(AUX_TAGS, token) === "past" && token.cForm.startsWith("仮定形")) {
        add("conditional");
      } else {
        add(lookup(AUX_TAGS, token));
      }
    }
  }

  // Kopula nur anzeigen, wenn sonst nichts Aussagekräftiges da ist.
  if (tags.length > 1) {
    const copula = tags.indexOf("copula");
    if (copula !== -1) tags.splice(copula, 1);
  }

  return tags;
}

/** Lesbare Beschreibung, z. B. "höflich · Vergangenheit". */
export function formatGrammar(tags: readonly string[]): string {
  return tags.map((tag) => grammarLabels[tag as GrammarTag] ?? tag).join(" · ");
}
