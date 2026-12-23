import { englishGrammarLabels } from "../english/grammar.js";
import type { Token } from "./tokenize.js";

/**
 * Grammatik-Merkmale einer Form. Die IDs werden in der Datenbank
 * gespeichert, die Beschriftungen nur für die Anzeige verwendet.
 */
export const grammarLabels = {
  polite: "polite",
  negative: "negative",
  past: "past",
  teForm: "te-form",
  progressive: "progressive / state (〜ている)",
  completive: "completed / unintended (〜てしまう)",
  benefactiveReceive: "for me / us (〜てくれる)",
  benefactiveGive: "for someone else (〜てあげる)",
  benefactiveGet: "have done / receive (〜てもらう)",
  request: "request (〜てください)",
  try: "try (〜てみる)",
  prepare: "in advance / leave as is (〜ておく)",
  direction: "direction / change (〜ていく / 〜てくる)",
  passive: "passive (〜れる / 〜られる)",
  potentialPassive: "potential or passive (〜られる)",
  potential: "potential (can)",
  resultative: "has been done (〜てある)",
  causative: "causative (make / let do)",
  desire: "want to (〜たい)",
  volitional: "volitional (let's / I'll)",
  conjecture: "probably (〜だろう / 〜でしょう)",
  confirmation: "isn't it? (〜じゃない)",
  hearsay: "apparently (〜らしい)",
  rude: "rude (〜やがる)",
  conditional: "conditional (〜ば / 〜たら)",
  imperative: "imperative",
  stem: "stem (connects to what follows)",
  attributive: "before a noun (〜な)",
  adverbial: "adverb form (〜く / 〜に)",
  copula: "copula (だ / です)",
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
  たがる: "desire",
  う: "volitional",
  よう: "volitional",
  ちゃう: "completive",
  じゃう: "completive",
  ちまう: "completive",
  じまう: "completive",
  // Zusammengezogen: してる, しとる, しとく, してく
  てる: "progressive",
  でる: "progressive",
  とる: "progressive",
  どる: "progressive",
  てらっしゃる: "progressive",
  とく: "prepare",
  どく: "prepare",
  とける: "prepare",
  てく: "direction",
  でく: "direction",
  らしい: "hearsay",
  やがる: "rude",
};

/** Hilfsverben nach て/で. */
const TE_AUX_TAGS: Record<string, GrammarTag> = {
  いる: "progressive",
  居る: "progressive",
  ある: "resultative",
  有る: "resultative",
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

/** Möglichkeitsformen von Hilfsverben: もらえる, いただける, いける, おける */
const POTENTIAL_AUX = new Set(["もらえる", "貰える", "いただける", "頂ける", "いける", "行ける", "おける", "置ける", "とける"]);

type GrammarToken = Pick<Token, "surface" | "pos1" | "pos2" | "cType" | "cForm" | "baseForm" | "lemma">;

const isCopula = (token: GrammarToken) => token.pos1 === "助動詞" && (token.lemma === "だ" || token.lemma === "です");

const lookup = <T>(table: Record<string, T>, token: GrammarToken): T | undefined =>
  // だ ist auch die Vergangenheit nach ん (死んだ), das verrät nur das Lemma
  token.lemma === "た" ? table["た"] : (table[token.baseForm] ?? table[token.lemma]);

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

  // 偽れた zerlegt UniDic in Befehl + た, gemeint ist die Möglichkeitsform
  if (head.cForm.startsWith("命令形")) add(rest[0]?.lemma === "た" ? "potential" : "imperative");
  if (head.cForm.startsWith("意志推量形")) add(isCopula(head) ? "conjecture" : "volitional");
  if (rest.length === 0 && head.cForm.startsWith("連用形") && head.surface !== head.baseForm) {
    if (head.pos1 === "動詞") add("stem");
    if (head.pos1 === "形容詞") add("adverbial");
  }
  // Eine Form, die selbst mit einem Hilfsverb beginnt (だった), z. B. Kopula
  if (head.pos1 === "助動詞") add(lookup(AUX_TAGS, head));

  for (const [index, token] of rest.entries()) {
    const previous = tokens[index];
    const isLast = index === rest.length - 1;

    // Letzte Endung bestimmt die Satzart: 待ってろ, 見てみよう, しましょう, 言っただろう
    const ending = () => {
      if (token.cForm.startsWith("意志推量形")) add(isCopula(token) || token.lemma === "た" ? "conjecture" : "volitional");
      if (token.cForm.startsWith("命令形") && token.lemma !== "ます") add("imperative");
      if (token.cForm === "仮定形-融合") add("conditional");
    };

    if (token.pos1 === "助詞" && token.pos2 === "接続助詞") {
      if (token.surface === "ば") add("conditional");
      else if (isLast) add("teForm");
      continue;
    }

    if (token.pos1 === "動詞" && isTeParticle(previous)) {
      const tag = lookup(TE_AUX_TAGS, token);
      // くれ / ください / くださいませ = Bitte
      if (tag === "benefactiveReceive" && token.cForm.startsWith("命令形")) {
        add("request");
        continue;
      }
      add(tag);
      if (POTENTIAL_AUX.has(token.baseForm)) add("potential");
      ending();
      continue;
    }

    if (token.pos1 === "形容詞" && token.baseForm === "ない") {
      // 言ったじゃない, いいじゃない: Rückfrage, keine Verneinung
      const asks = previous !== head && isCopula(previous) && previous.cForm.endsWith("融合") && (head.pos1 === "動詞" || head.pos1 === "形容詞");
      add(asks ? "confirmation" : "negative");
      ending();
      continue;
    }

    if (token.pos1 === "助動詞") {
      const tag = lookup(AUX_TAGS, token);
      if (tag === "past" && token.cForm.startsWith("仮定形")) {
        // たら ist die Bedingungsform von た
        add("conditional");
      } else if (token.lemma === "まい") {
        add("negative");
        add("conjecture");
      } else if (tag === "passive") {
        // おられる ist höflich, nicht passiv. られる nach 食べ/見/来 kann beides sein.
        if (previous.baseForm !== "おる") {
          const both = token.baseForm === "られる" && previous.pos1 !== "助動詞" && /^(上一段|下一段|カ行変格)/.test(previous.cType);
          add(both ? "potentialPassive" : "passive");
        }
      } else if (isCopula(token) && isLast && token.cForm === "連用形-ニ") {
        add("adverbial");
      } else if (isCopula(token) && isLast && token.surface === "な") {
        if (head.pos1 !== "動詞") add("attributive");
        else if (previous === head) {
          // 構うな: Verbot
          add("negative");
          add("imperative");
        }
      } else if (tag === "copula" && token.cForm.startsWith("仮定形")) {
        add("conditional");
      } else if (tag === "progressive" && token.cForm.endsWith("省略")) {
        // UniDic liest ein て am Satzende als verkürztes てる
        add("teForm");
        continue;
      } else {
        add(tag);
      }
      if (POTENTIAL_AUX.has(token.baseForm)) add("potential");
      ending();
    }
  }

  // Kopula nur anzeigen, wenn sonst nichts Aussagekräftiges da ist.
  if (tags.length > 1) {
    const copula = tags.indexOf("copula");
    if (copula !== -1) tags.splice(copula, 1);
  }

  return tags;
}

const labels: Record<string, string> = { ...grammarLabels, ...englishGrammarLabels };

/** Lesbare Beschreibung, z. B. "polite · past". Gilt für alle Lernsprachen. */
export function formatGrammar(tags: readonly string[]): string {
  return tags.map((tag) => labels[tag] ?? tag).join(" · ");
}
