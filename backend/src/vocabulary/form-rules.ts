/** Was über japanische Formen für jede Zielsprache gilt */
export interface FormInput {
  surface: string;
  baseForm: string;
  pos: string;
  /** Merkmale aus lib/japanese/grammar.ts, in der Reihenfolge des Textes */
  grammar: readonly string[];
}

/** だ, です und ihre Kurzformen */
export const COPULA = new Set(["だ", "です", "っす", "じゃ"]);

/** 〜ている ist hier ein Zustand, den Englisch mit der einfachen Form ausdrückt: 知っている = know */
export const STATIVE = new Set(["知る", "しる", "分かる", "わかる", "解る", "判る", "持つ", "もつ", "似る", "違う", "ちがう", "思う", "おもう", "信じる", "信ずる", "愛する"]);

/** 〜ている ist hier das Ergebnis einer Veränderung: 死んでいる = has died */
export const RESULT = new Set(
  "死ぬ 来る くる 行く いく 落ちる 入る 出る なる 成る 帰る 着く 開く 閉まる 止まる 変わる 終わる 始まる 残る 消える 壊れる 割れる 決まる 起きる 倒れる 折れる 切れる 外れる 縮む 減る 増える 付く 汚れる 慣れる 疲れる 亡くなる 遅れる".split(" "),
);

/** Eher Grammatik als Vokabel, eine gebeugte Übersetzung ergäbe keinen Sinn */
export const GRAMMATICAL = new Set(["よう", "みたい", "そう", "ふう", "こんな", "そんな", "あんな", "どんな"]);
