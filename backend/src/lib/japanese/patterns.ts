import type { PatternId } from "./pattern-texts.js";
import { isTeParticle } from "./grammar.js";
import { isPotentialOf, type LearningUnit, type Token } from "./tokenize.js";

/**
 * Erkennt Satzmuster wie 〜てしまう oder 〜なければならない an den UniDic-Wörtern eines Satzes. Die Erklärungen dazu
 * stehen in pattern-texts.ts. Eine falsche Erklärung schadet mehr als eine fehlende: Was sich an den Wörtern allein nicht
 * sicher unterscheiden lässt (行くな als Verbot oder Ausruf), wird nur in eindeutiger Umgebung erkannt.
 */
export interface PatternMatch {
  id: PatternId;
  /** UTF-16-Offsets im Text, auf ganze Wörter erweitert */
  start: number;
  end: number;
}

type Test = (token: Token) => boolean;
interface Step {
  /** Bekommt am Textende null */
  test: (token: Token | null) => boolean;
  optional?: boolean;
  /** Umgebung: muss passen, gehört aber nicht zum Muster */
  context?: boolean;
}
type Part = Test | Step;

// Bausteine

const all = (...tests: Test[]): Test => (token) => tests.every((test) => test(token));
const any = (...tests: Test[]): Test => (token) => tests.some((test) => test(token));
const not = (test: Test): Test => (token) => !test(token);
const opt = (test: Test): Step => ({ test: (token) => token !== null && test(token), optional: true });
/** Umgebung vor oder nach dem Muster */
const near = (test: Test): Step => ({ test: (token) => token !== null && test(token), context: true });
/** Danach darf das nicht kommen */
const notNext = (test: Test): Step => ({ test: (token) => token === null || !test(token), context: true });

const pos = (...values: string[]): Test => (token) => values.includes(token.pos1);
const surface = (...values: string[]): Test => (token) => values.includes(token.surface);
const base = (...values: string[]): Test => (token) => values.includes(token.baseForm);
const lemma = (...values: string[]): Test => (token) => values.includes(token.lemma);
const form = (...values: string[]): Test => (token) => values.some((value) => token.cForm.startsWith(value));

const verb = pos("動詞");
const adjective = pos("形容詞");
const auxiliary = pos("助動詞");
const particle = pos("助詞");
const noun = pos("名詞", "代名詞");
const inflected = any(verb, adjective, auxiliary);
const p = (...values: string[]): Test => all(particle, surface(...values));
const aux = (...values: string[]): Test => all(auxiliary, base(...values));

const isVerb = (...values: string[]) => all(verb, base(...values));
const te = (token: Token) => isTeParticle(token) && token.pos2 === "接続助詞";
/** Das zusammengezogene ては: 食べちゃだめ */
const cha = all(p("ちゃ", "じゃ"), (token) => token.pos2 === "接続助詞");
const copula = all(auxiliary, lemma("だ", "です"));
/** だ, です, だった, でした, でしょう, aber nicht で, に, な und なら */
const copulaEnd = all(copula, not(form("連用形-一般", "連用形-ニ", "連用形-融合", "連体形", "仮定形")));
const copulaDe = all(copula, surface("で", "じゃ"));
const past = all(auxiliary, lemma("た"));
/** ない, auch als Adjektiv wie in 高くない */
const nai = all(any(auxiliary, adjective), base("ない", "無い", "ねえ", "ねぇ"));
const negative = any(nai, all(auxiliary, lemma("ず", "まい")));
const good = all(adjective, lemma("良い"));
const goodNow = all(good, form("終止形", "連体形"));
const fine = any(good, all(verb, lemma("構う")), lemma("大丈夫"));
const bad = lemma("駄目");
/** Beugbares am Satzende oder vor einem Nomen: 行く, 高い, 行った, 行かない */
const plain = all(inflected, form("終止形", "連体形"));
const plainVerb = all(verb, form("終止形", "連体形"));
const plainNai = all(nai, form("終止形", "連体形"));
const na = all(copula, surface("な"));
const no = p("の");
const nominalizer = all(particle, lemma("の"), (token) => token.pos2 === "準体助詞");
const verbStem = all(verb, form("連用形-一般"));
/** Wortteil vor すぎる und そう: 食べ, 高, 静か, 食べた(い) */
const softStem = any(verbStem, all(any(adjective, auxiliary), form("語幹")), all(auxiliary, form("連用形-一般"), not(copula)), pos("形状詞"));
/** いう in こういうこと, そういうつもり */
const iu = all(verb, lemma("言う"), base("いう"));
const stop = pos("補助記号", "空白", "記号");
const fullStop = surface("。", "！", "!", "…", "‥");
const mildEnding = all(particle, (token) => token.pos2 === "終助詞", lemma("ね", "よ", "な"));
/** Der Satz ist hier zu Ende, höchstens ein ね oder よ folgt noch. Ein Komma oder Leerzeichen reicht nicht. */
const atEnd: Step = { test: (token) => token === null || fullStop(token) || mildEnding(token), context: true };
/** Die Form davor zählt nicht mit, damit 食べさせて in 食べさせてください als eigenes Muster bleibt */
const beforeEnding = near(any(verb, all(auxiliary, not(copula))));
const teVerb = [beforeEnding, te] as const;
const volitional = all(any(verb, auxiliary), form("意志推量形"), (token) => /[うー]$/.test(token.surface), not(copula), not(past), not(base("来す")));
/** 読める zu 読む, ohne Hilfsverben und feste Wendungen wie いけない */
const canDo = all(verb, (token) => isPotentialOf(token.baseForm, token.lemma), not(form("命令形", "意志推量形")), not(base("いける", "もらえる", "いただける", "おける", "貰える", "頂ける")));
const ichidan = all(verb, (token) => /^(上一段|下一段|カ行変格)/.test(token.cType));
const wa = p("は");
const mo = p("も");
const ni = surface("に");
/** よう wie in ように, ようだ */
const you = all(pos("形状詞"), lemma("様"));
const existsNot: Part[] = [any(nai, isVerb("ある"))];

/** なきゃ, kurz für なければ */
const nakya = all(nai, surface("なきゃ", "なけりゃ"));
/** Was nach ては „nicht dürfen“ und nach なければ „müssen“ heißt */
const FORBIDDEN: Part[][] = [
  [isVerb("いける", "なる"), opt(aux("ます")), negative],
  [surface("いか", "イカ"), surface("ん", "ぬ")],
  [bad],
];

type Rule = [PatternId, ...Part[]];

/** Muster aus festen Folgen. Von mehreren am selben Ort gewinnt das längste, bei gleicher Länge das frühere. */
const RULES: Rule[] = [
  // Nach der て-Form
  ["teIru", ...teVerb, all(verb, lemma("居る", "いらっしゃる", "おる"), not(base("居る")))],
  ["teIru", inflected, all(aux("てる", "でる", "とる", "どる"), not((token) => token.cForm.endsWith("省略")))],
  // 行ってらっしゃい ist ein Gruß
  ["teIru", inflected, all(aux("てらっしゃる"), not(surface("てらっしゃい", "でらっしゃい")))],
  ["teAru", verb, te, isVerb("ある")],
  ["teShimau", ...teVerb, isVerb("しまう", "仕舞う")],
  ["teShimau", inflected, aux("ちゃう", "じゃう", "ちまう", "じまう")],
  ["teOku", verb, te, isVerb("おく", "おける")],
  ["teOku", verb, aux("とく", "どく", "とける")],
  ["teMiru", ...teVerb, isVerb("みる")],
  ["teIku", ...teVerb, isVerb("いく", "行く", "いける")],
  ["teIku", verb, aux("てく", "でく")],
  ["teKuru", ...teVerb, isVerb("くる", "来る")],
  ["teKureru", ...teVerb, all(verb, lemma("呉れる", "下さる"), not(form("命令形")))],
  ["teAgeru", ...teVerb, isVerb("あげる", "やる", "さしあげる")],
  ["teMorau", ...teVerb, all(verb, lemma("貰う", "頂く"))],
  ["naideKudasai", verb, plainNai, te, all(verb, lemma("呉れる", "下さる"), form("命令形"))],
  ["naideKudasai", verb, plainNai, te, lemma("頂戴")],
  ["naideHoshii", verb, plainNai, te, lemma("欲しい")],
  ["teKudasai", ...teVerb, all(verb, lemma("呉れる", "下さる"), form("命令形"))],
  ["teKudasai", ...teVerb, lemma("頂戴")],
  ["teHoshii", ...teVerb, lemma("欲しい")],
  ["teMoIi", verb, te, mo, fine],
  ["teMoIi", verb, te, goodNow, notNext(noun)],
  ["nakuteMoIi", inflected, all(nai, surface("なく")), te, opt(mo), any(goodNow, all(fine, not(good)))],
  ...FORBIDDEN.flatMap((end): Rule[] => [["teWaIkenai", verb, te, wa, ...end], ["teWaIkenai", verb, cha, ...end]]),
  ["teKara", verb, te, p("から"), notNext(p("の"))],
  ["teMo", inflected, te, mo],
  ["teYokatta", ...teVerb, all(good, form("連用形-促音便")), past],
  ["teBakari", verb, te, all(particle, lemma("ばかり", "ばっかり", "ばっか"))],

  // Müssen
  ...FORBIDDEN.flatMap((end): Rule[] => [
    ["must", inflected, all(any(nai, all(auxiliary, lemma("ず"))), form("仮定形")), p("ば"), ...end],
    ["must", inflected, nakya, ...end],
    ["must", inflected, all(nai, surface("なく")), te, wa, ...end],
    ["must", inflected, all(nai, surface("なく")), cha, ...end],
    ["must", inflected, plainNai, p("と"), ...end],
  ]),
  // Verkürzt am Satzende: もう行かなきゃ
  ["must", beforeEnding, nakya, atEnd],
  ["must", beforeEnding, all(nai, surface("なく")), cha, atEnd],
  ["must", verb, plainNai, p("と"), atEnd],
  ["zaruWoEnai", verb, surface("ざる"), p("を"), all(verb, lemma("得る")), opt(aux("ます")), negative],

  // Verneinung
  ["naide", beforeEnding, plainNai, te],
  ["zuNi", beforeEnding, all(auxiliary, lemma("ず"), surface("ず")), ni],

  ["zuNiWaIrarenai", beforeEnding, all(auxiliary, lemma("ず"), surface("ず")), ni, wa, isVerb("いる", "居る"), aux("られる"), opt(aux("ます")), negative],
  ["zuNiWaIrarenai", beforeEnding, plainNai, te, wa, isVerb("いる", "居る"), aux("られる"), opt(aux("ます")), negative],

  // Bedingungen und Vorschläge
  ["tara", inflected, all(past, form("仮定形"))],
  ["taraDou", verb, all(past, form("仮定形")), any(surface("どう"), lemma("如何")), { test: (token) => token === null || stop(token) || copula(token) || surface("か", "よ")(token), context: true }],
  ["baIi", inflected, p("ば"), goodNow],
  ["baIi", inflected, all(past, form("仮定形")), goodNow],
  ["baYokatta", inflected, p("ば"), all(good, form("連用形-促音便")), past],
  ["baYokatta", inflected, all(past, form("仮定形")), all(good, form("連用形-促音便")), past],
  ["baYokatta", inflected, nakya, all(good, form("連用形-促音便")), past],
  ["ba", all(inflected, form("仮定形"), not(copula)), p("ば")],
  ["nara", all(copula, surface("なら"))],
  ["toIi", all(plainVerb, not(iu)), all(p("と"), (token) => token.pos2 === "接続助詞"), goodNow],
  ["houGaIi", any(past, plainNai, plainVerb), surface("ほう", "方"), p("が"), goodNow],

  // Erfahrung, Können, Entscheidungen
  ["taKotoGaAru", past, lemma("事"), any(p("が", "は", "も")), ...existsNot],
  ["taKotoGaAru", past, lemma("事"), ...existsNot],
  ["kotoGaDekiru", plainVerb, lemma("事"), p("が", "は", "も", "さえ", "しか"), all(verb, lemma("出来る"))],
  ["potential", all(canDo, plain)],
  // Allein stehend ist 聞け meist der Befehl, UniDic hält es trotzdem für 聞ける
  ["potential", canDo, near(any(auxiliary, te))],
  ["potential", all(canDo, form("仮定形")), near(p("ば"))],
  ["kotoNiSuru", any(all(plainVerb, not(iu)), plainNai), lemma("事"), ni, all(verb, lemma("為る"))],
  ["kotoNiNaru", any(all(plainVerb, not(iu)), plainNai), lemma("事"), ni, all(verb, lemma("成る"))],
  ["youNiSuru", any(all(plainVerb, not(lemma("思う"))), plainNai), you, ni, all(verb, lemma("為る"))],
  ["youNiNaru", any(all(plainVerb, not(lemma("思う"))), all(auxiliary, plain, not(past), not(copula))), you, ni, all(verb, lemma("成る"))],
  ["youNiWish", all(aux("ます"), plain), you, ni, atEnd],
  ["youNiWish", aux("ます"), negative, you, ni, atEnd],
  ["naiYouNi", plainNai, you, ni],

  // Absicht und Wunsch
  ["tai", inflected, all(aux("たい"), not(form("語幹")))],
  ["tagaru", inflected, aux("たがる")],
  ["volitional", volitional],
  ["volitional", inflected, all(volitional, auxiliary)],
  ["youToSuru", volitional, p("と"), all(verb, lemma("為る"))],
  ["youToSuru", volitional, p("と"), mo, all(verb, lemma("為る"))],
  ["youToOmou", volitional, p("と", "って"), all(verb, lemma("思う"))],
  ["tsumori", any(all(plainVerb, not(iu)), plainNai), lemma("積り")],
  ["niIku", verbStem, all(particle, ni), all(verb, lemma("行く", "来る", "帰る", "返る", "戻る", "出掛ける"))],
  ["tameNi", any(no, plainVerb, plainNai, past, na), all(noun, lemma("為"))],

  // Vermutung und Eindruck
  ["kamoshirenai", p("か"), mo, all(verb, lemma("知れる")), opt(aux("ます")), negative],
  ["kamoshirenai", near(plain), p("か"), mo, atEnd],
  ["darou", all(copula, form("意志推量形"))],
  ["hazu", any(plain, na, no), all(noun, lemma("筈"))],
  ["hazuGaNai", any(plain, na, no, pos("連体詞")), all(noun, lemma("筈")), p("が", "は", "も"), ...existsNot],
  ["hazuGaNai", any(plain, na, no, pos("連体詞")), all(noun, lemma("筈")), nai],
  ["niChigaiNai", ni, lemma("違い"), nai],
  ["niChigaiNai", ni, lemma("違い"), isVerb("ある"), aux("ます"), negative],
  ["rashii", aux("らしい")],
  ["mitai", all(pos("形状詞"), lemma("みたい"))],
  ["noYou", no, you],
  ["youDa", all(plain, not(copula)), you, copulaEnd],
  ["souLook", softStem, all(pos("形状詞"), lemma("そう-様態"))],
  ["souLook", noun, all(pos("形状詞"), lemma("そう-様態"))],
  ["souHearsay", plain, lemma("そう-伝聞"), copulaEnd],
  ["ppoi", near(any(noun, inflected, pos("形状詞"))), all(pos("接尾辞"), base("っぽい", "ぽい"))],
  ["kana", p("か"), all(particle, lemma("な"), (token) => token.pos2 === "終助詞")],
  ["kana", p("かしら")],
  ["kaDouKa", near(any(inflected, noun, pos("形状詞"))), p("か"), surface("どう"), p("か")],
  ["toWaKagiranai", p("と"), p("は", "も"), all(verb, lemma("限る")), opt(aux("ます")), negative],

  // Pflicht, Schluss, Begründung
  ["beki", near(inflected), all(auxiliary, lemma("べし"))],
  ["noDa", any(plain, na), nominalizer, all(copulaEnd, not(form("意志推量形")))],
  ["node", any(plain, na), nominalizer, all(surface("で"), any(copula, particle)), notNext(any(wa, mo, isVerb("ある", "ござる"), nai))],
  ["noni", any(all(any(adjective, auxiliary), plain), na), nominalizer, all(particle, ni), notNext(any(wa, mo, all(verb, lemma("為る", "成る", "決める"))))],
  ["noni", plainVerb, nominalizer, all(particle, ni), { test: (token) => token === null || fullStop(token), context: true }],
  ["kuseNi", any(plain, na, no), all(noun, lemma("癖")), all(particle, ni)],
  ["okageDe", any(plain, na, no), lemma("御陰", "お陰"), any(copula, surface("で"))],
  ["seiDe", any(past, na, no, plain), all(noun, lemma("所為")), any(copula, surface("で"), ni)],
  ["wakeDa", any(all(plain, not(iu)), na), all(noun, lemma("訳")), copulaEnd],
  ["wakeGaNai", any(plain, na, pos("連体詞")), all(noun, lemma("訳")), p("が", "は", "も"), ...existsNot],
  ["wakeGaNai", any(plain, na, pos("連体詞")), all(noun, lemma("訳")), nai],
  ["wakeJaNai", any(all(plain, not(iu)), na), all(noun, lemma("訳")), copulaDe, opt(wa), nai],
  ["wakeNiWaIkanai", plain, all(noun, lemma("訳")), ni, p("は", "も"), all(verb, lemma("行く")), opt(aux("ます")), negative],

  // Zeit und Ablauf
  ["maeNi", all(plainVerb, not(iu)), all(noun, surface("前", "まえ")), all(particle, ni)],
  ["taAto", past, all(noun, lemma("後"), surface("後", "あと"))],
  ["uchiNi", any(all(plain, not(past), not(copula))), all(noun, lemma("内"), surface("うち")), ni],
  ["uchiNi", near(surface("今", "朝", "昼", "子供", "学生", "若い")), no, all(noun, lemma("内"), surface("うち")), ni],
  ["mama", any(past, plainNai, no), all(noun, lemma("侭", "儘"), surface("まま", "儘"))],
  ["taBakari", past, all(particle, lemma("ばかり", "ばっかり", "ばっか")), notNext(ni)],
  ["tokoroDatta", all(plainVerb, not(lemma("居る", "有る", "言う"))), all(noun, lemma("所"), surface("ところ", "とこ")), copula, past],
  ["nagara", all(verb, form("連用形"), not(lemma("居る", "生まれる"))), p("ながら")],
  ["tari", any(all(inflected, form("連用形"))), all(particle, lemma("たり"))],

  // Angehängte Verben und Endungen
  ["sugiru", softStem, any(isVerb("すぎる", "過ぎる"), all(pos("接尾辞"), lemma("過ぎ")))],
  ["yasui", verbStem, all(pos("接尾辞"), lemma("易い"))],
  ["nikui", verbStem, all(pos("接尾辞"), lemma("難い", "辛い"), base("にくい", "難い", "づらい", "辛い"))],
  ["hajimeru", verbStem, isVerb("始める", "はじめる")],
  ["tsuzukeru", verbStem, isVerb("続ける", "つづける")],
  ["owaru", verbStem, isVerb("終わる", "終える", "おわる")],
  ["dasu", all(verbStem, lemma("降る", "泣く", "笑う", "走る", "動く", "怒る", "歌う", "喋る")), isVerb("出す", "だす")],
  ["causativePassive", verb, aux("せる", "させる"), aux("られる")],
  ["causative", all(verb, not(lemma("知る"))), aux("せる", "させる")],
  ["passive", all(verb, not(ichidan), not(base("おる"))), aux("れる")],
  ["rareru", all(verb, not(lemma("居る"))), aux("られる")],

  // Aufforderungen und Höflichkeit
  ["nasai", { ...near(not(surface("お", "御"))) }, verbStem, all(verb, lemma("為さる"), form("命令形"))],
  ["prohibition", all(any(verb, aux("せる", "させる", "れる", "られる")), form("終止形")), all(p("な"), (token) => token.pos2 === "終助詞"), near(all(particle, lemma("よ")))],
  ["prohibition", all(any(verb, aux("せる", "させる")), form("終止形"), not(lemma("有る", "居る", "出来る", "分かる", "違う", "成る", "見える", "聞こえる", "為る"))), all(p("な"), (token) => token.pos2 === "終助詞"), near(surface("！", "!"))],
  ["oKudasai", all(pos("接頭辞"), lemma("御")), any(verbStem, noun), all(verb, lemma("下さる"), form("命令形"))],
  ["oKudasai", lemma("御覧"), all(verb, lemma("下さる"), form("命令形"))],

  // Partikel und Vergleiche
  ["shikaNai", all(plainVerb, form("終止形", "連体形")), p("しか"), ...existsNot],
  ["niTotte", near(all(noun, not(surface("手")))), ni, isVerb("とる"), te],
  ["niTsuite", near(any(noun, pos("接尾辞"))), ni, isVerb("つく"), te, notNext(all(verb, lemma("行く", "来る", "居る", "上げる", "呉れる", "おる")))],
  ["niYotte", near(any(noun, pos("接尾辞"))), ni, all(verb, lemma("因る"), base("よる")), te],
  ["niTaishite", ni, all(verb, lemma("対する")), te],
  ["toIu", p("と", "って"), all(iu, form("連体形")), near(all(any(noun, nominalizer), not(lemma("訳"))))],
  ["yori", near(any(noun, plain, pos("接尾辞"))), all(particle, base("より"), (token) => token.pos2 === "格助詞")],
  ["nante", near(any(noun, pos("接尾辞"), plain)), p("なんて", "なんか")],
  ["kke", p("っけ")],
];

const toStep = (part: Part): Step => (typeof part === "function" ? { test: (token) => token !== null && part(token) } : part);
const PREPARED = RULES.map(([id, ...parts]) => ({ id, steps: parts.map(toStep) }));

/** Zusammenhängende Wörter `from` bis vor `to` */
interface Range {
  id: PatternId;
  from: number;
  to: number;
  /** Dazwischen steht anderes (しか … ない), das eigene Muster haben darf */
  gap?: boolean;
}

/** Passt die Regel ab `position`? Liefert Anfang und Ende ohne Umgebung. */
function matchAt(tokens: readonly Token[], steps: readonly Step[], position: number, index = 0): { from: number; to: number } | null {
  if (index === steps.length) return { from: position, to: position };
  const step = steps[index];
  if (step.test(tokens[position] ?? null)) {
    const rest = matchAt(tokens, steps, position + 1, index + 1);
    if (rest) {
      if (!step.context) return { from: position, to: rest.to };
      // Umgebung zählt nicht mit: Am Anfang beginnt das Muster dahinter, am Ende hört es davor auf
      return index === 0 ? rest : { from: position, to: position };
    }
  }
  return step.optional ? matchAt(tokens, steps, position, index + 1) : null;
}

/** しか … ない und さえ … ば: Die Teile stehen getrennt, aber im selben Satzteil. */
function gapRanges(tokens: readonly Token[]): Range[] {
  const ranges: Range[] = [];
  const search = (id: PatternId, from: number, reach: number, end: Test) => {
    for (let i = from + 1; i < tokens.length && i <= from + reach && !stop(tokens[i]); i++) {
      if (end(tokens[i])) return void ranges.push({ id, from, to: i + 1, gap: true });
    }
  };
  tokens.forEach((token, i) => {
    if (p("しか")(token)) search("shika", i, 8, negative);
    if (p("さえ")(token)) search("saeBa", i, 5, any(p("ば"), all(past, form("仮定形"))));
  });
  return ranges;
}

/** 歩けば歩くほど: beide Male dasselbe Wort */
function baHodoRanges(tokens: readonly Token[]): Range[] {
  return tokens.flatMap((token, i) =>
    form("仮定形")(token) && tokens[i + 1]?.surface === "ば" && tokens[i + 2]?.lemma === token.lemma && tokens[i + 3]?.surface === "ほど"
      ? [{ id: "baHodo" as const, from: i, to: i + 4 }]
      : [],
  );
}

/** Feste Wörter, die nur aussehen wie ein Muster: もしかしたら, ひょっとしたら, そういえば, 何という */
function isFixedWord(tokens: readonly Token[], { id, from, to }: Range): boolean {
  const before = tokens[from - 1];
  if (!before) return false;
  if (id === "tara") {
    const doing = tokens[to - 2]?.lemma === "為る";
    return doing && (before.surface === "ひょっと" || (before.surface === "か" && ["もし", "若し"].includes(tokens[from - 2]?.surface)));
  }
  if (id === "ba") return tokens[from].lemma === "言う" && ["そう", "と", "って"].includes(before.surface);
  if (id === "nara") return before.lemma === "何故";
  if (id === "toIu") return before.lemma === "何";
  // どうしても, それにしても, 何としても
  if (id === "teMo" && tokens[from].lemma === "為る") {
    return ["どう", "に"].includes(before.surface) || (before.surface === "と" && tokens[from - 2]?.lemma === "何");
  }
  if (id === "yori") return ["其れ", "何"].includes(before.lemma);
  return false;
}

/** Findet die Muster eines Satzes in ihrer Reihenfolge, jedes höchstens einmal. */
export function findPatterns(units: readonly LearningUnit[], tokens: readonly Token[]): PatternMatch[] {
  const ranges: Range[] = [...baHodoRanges(tokens), ...gapRanges(tokens)];
  for (const { id, steps } of PREPARED) {
    for (let i = 0; i < tokens.length; i++) {
      const found = matchAt(tokens, steps, i);
      if (found && found.to > found.from) ranges.push({ id, ...found });
    }
  }
  const candidates = ranges.filter((range) => !isFixedWord(tokens, range));

  // 食べてもいい ist nicht auch noch 〜ても: Was ganz in einem längeren Muster steckt, fällt weg
  const covered = (range: Range, index: number) =>
    candidates.some((other, i) => {
      if (other === range || other.gap || other.id === range.id || other.from > range.from || other.to < range.to) return false;
      return other.to - other.from > range.to - range.from || i < index;
    });

  const seen = new Set<PatternId>();
  return candidates
    .filter((range, index) => !covered(range, index))
    .sort((a, b) => a.from - b.from || a.to - b.to)
    .flatMap(({ id, from, to }) => {
      if (seen.has(id)) return [];
      seen.add(id);
      const [first, last] = [tokens[from], tokens[to - 1]];
      return [{
        id,
        start: units.find((unit) => unit.start <= first.start && unit.end > first.start)?.start ?? first.start,
        end: units.find((unit) => unit.start < last.end && unit.end >= last.end)?.end ?? last.end,
      }];
    });
}
