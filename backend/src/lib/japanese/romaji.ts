/** Mit lateinischen Buchstaben Getipptes mit Kana vergleichen, in allen üblichen Umschriften (shi/si, tsu/tu, ō/ou/oo). */

const VOWELS: Record<string, string> = { a: "あ", i: "い", u: "う", e: "え", o: "お" };

/** Umschriften je Silbe, die gebräuchlichste zuerst */
const SYLLABLES: Record<string, string[]> = {
  を: ["wo", "o"], ゔ: ["vu", "bu"], ゎ: ["wa"],
  し: ["shi", "si", "ci"], ち: ["chi", "ti"], つ: ["tsu", "tu"], ふ: ["fu", "hu"],
  じ: ["ji", "zi"], ぢ: ["ji", "di", "zi"], づ: ["zu", "du", "dzu"],
  しぇ: ["she", "sye"], ちぇ: ["che", "tye"], じぇ: ["je", "zye", "jye"],
  てぃ: ["ti", "thi"], でぃ: ["di", "dhi"], とぅ: ["tu", "twu"], どぅ: ["du", "dwu"], でゅ: ["dyu", "dhu"], てゅ: ["tyu", "thu"],
  ふぁ: ["fa"], ふぃ: ["fi"], ふぇ: ["fe"], ふぉ: ["fo"], ふゅ: ["fyu"],
  ゔぁ: ["va", "ba"], ゔぃ: ["vi", "bi"], ゔぇ: ["ve", "be"], ゔぉ: ["vo", "bo"],
  うぃ: ["wi"], うぇ: ["we"], うぉ: ["wo"],
  つぁ: ["tsa"], つぃ: ["tsi"], つぇ: ["tse"], つぉ: ["tso"],
};
const ROWS: [consonant: string, kana: string][] = [
  ["", "あいうえお"], ["k", "かきくけこ"], ["g", "がぎぐげご"], ["s", "さしすせそ"], ["z", "ざじずぜぞ"], ["t", "たちつてと"], ["d", "だぢづでど"],
  ["n", "なにぬねの"], ["h", "はひふへほ"], ["b", "ばびぶべぼ"], ["p", "ぱぴぷぺぽ"], ["m", "まみむめも"], ["r", "らりるれろ"],
];
for (const [consonant, kana] of ROWS) [...kana].forEach((char, i) => (SYLLABLES[char] ??= [consonant + "aiueo"[i]]));
for (const [char, romaji] of Object.entries({ や: "ya", ゆ: "yu", よ: "yo", わ: "wa", ゐ: "wi", ゑ: "we" })) SYLLABLES[char] = [romaji];
for (const [char, romaji] of Object.entries({ ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o" })) SYLLABLES[char] = [romaji, `x${romaji}`, `l${romaji}`];
for (const [char, vowel] of [["ゃ", "a"], ["ゅ", "u"], ["ょ", "o"]]) {
  SYLLABLES[char] = [`y${vowel}`, `xy${vowel}`, `ly${vowel}`];
  for (const [consonant, kana] of ROWS) if (consonant) SYLLABLES[kana[1] + char] = [`${consonant}y${vowel}`];
  SYLLABLES[`し${char}`] = [`sh${vowel}`, `sy${vowel}`];
  SYLLABLES[`ち${char}`] = [`ch${vowel}`, `ty${vowel}`, `cy${vowel}`];
  SYLLABLES[`じ${char}`] = SYLLABLES[`ぢ${char}`] = [`j${vowel}`, `zy${vowel}`, `jy${vowel}`];
}

/** Welche Vokale einen Vokal verlängern: えい und おう klingen wie ええ und おお */
const LENGTHENS: Record<string, string> = { a: "あ", i: "い", u: "う", e: "えい", o: "おう" };

export const toHiragana = (text: string) => text.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

interface Syllable {
  kana: string;
  /** Vokal davor, den dieses Zeichen verlängert */
  lengthens: string | null;
}

function syllables(kana: string): Syllable[] {
  const result: Syllable[] = [];
  let vowel: string | null = null;
  for (let i = 0; i < kana.length; i++) {
    const pair = kana.slice(i, i + 2);
    const text = pair.length === 2 && SYLLABLES[pair] ? pair : kana[i];
    if (vowel && (text === "ー" || LENGTHENS[vowel].includes(text))) {
      result.push({ kana: text, lengthens: vowel });
      continue;
    }
    result.push({ kana: text, lengthens: null });
    vowel = SYLLABLES[text]?.[0].at(-1) ?? null;
    i += text.length - 1;
  }
  return result;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** Ausdruck, der jede Umschrift dieser Hiragana trifft. Lange Vokale mit Strich (ō) stehen darin als "o-". */
function romajiPattern(kana: string): RegExp {
  const parts = syllables(kana);
  let pattern = "";
  /** っ verdoppelt den Anfang der nächsten Silbe */
  let doubled = false;
  const SMALL_TSU = "(?:[xl]ts?u)";
  parts.forEach(({ kana: char, lengthens }, i) => {
    if (lengthens) {
      pattern += `(?:${[...LENGTHENS[lengthens]].map((c) => Object.keys(VOWELS).find((v) => VOWELS[v] === c)).join("|")}|-)`;
      return;
    }
    if (char === "っ") {
      // Am Ende (あっ) schreibt man es oft gar nicht
      if (i === parts.length - 1) pattern += `(?:${SMALL_TSU}|t|')?`;
      doubled = true;
      return;
    }
    let spellings = char === "ん" ? ["n'", "nn", "n", "m(?=[bmp])"] : (SYLLABLES[char]?.map(escape) ?? [escape(char)]);
    // こんにちは, では: am Ende wird は meist wa gesprochen
    if (char === "は" && i > 0 && i === parts.length - 1) spellings = [...spellings, "wa"];
    if (doubled) {
      spellings = spellings.flatMap((s) => [...(/^[a-z]/.test(s) && !/^[aiueo]/.test(s) ? [s[0] + s] : [s]), ...(s.startsWith("ch") ? [`t${s}`] : []), SMALL_TSU + s]);
      doubled = false;
    }
    pattern += `(?:${spellings.join("|")})`;
  });
  return new RegExp(`^${pattern}$`);
}

/** Ist das in lateinischen Buchstaben geschrieben? */
export const isRomaji = (text: string) => /^[a-zāīūēōâîûêô'’\- ]+$/iu.test(text.normalize("NFKC"));

const MACRONS: Record<string, string> = { ā: "a-", ī: "i-", ū: "u-", ē: "e-", ō: "o-", â: "a-", î: "i-", û: "u-", ê: "e-", ô: "o-" };

/** Steht `typed` in irgendeiner Umschrift für diese Kana? */
export function romajiMatches(typed: string, kana: string): boolean {
  const text = typed
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[āīūēōâîûêô]/g, (c) => MACRONS[c])
    .replace(/’/g, "'")
    .replace(/ /g, "");
  return romajiPattern(toHiragana(kana)).test(text);
}

/** Kana so vereinheitlicht, dass gleich Klingendes gleich ist: Katakana, づ und ず, おう und おお */
export function soundKey(kana: string): string {
  return syllables(toHiragana(kana.normalize("NFKC")))
    .map(({ kana: char, lengthens }) => (lengthens ? "ー" : char.replace("づ", "ず").replace("ぢ", "じ").replace("を", "お")))
    .join("");
}
