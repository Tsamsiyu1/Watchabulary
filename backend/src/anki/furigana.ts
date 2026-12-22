import type { FuriganaPart } from "../lib/japanese/tokenize.js";

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

export const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\n", "<br>");

/** Lesung nur über dem Kanji-Teil: Gleiche Kana am Anfang und Ende fallen weg (お客様, 食べる). */
function trimKana(text: string, { start, end, reading }: FuriganaPart): FuriganaPart {
  while (end - start > 1 && reading.length > 1 && KANA.test(text[start]) && text[start] === reading[0]) {
    start++;
    reading = reading.slice(1);
  }
  while (end - start > 1 && reading.length > 1 && KANA.test(text[end - 1]) && text[end - 1] === reading.at(-1)) {
    end--;
    reading = reading.slice(0, -1);
  }
  return { start, end, reading };
}

/**
 * HTML für ein Anki-Feld, `bold` wird hervorgehoben. Mit `furigana` in der Schreibweise von Ankis Filter
 * {{furigana:…}}: " 食[た]べる". Das Leerzeichen trennt vom Text davor, Anki zeigt es nicht an.
 */
export function ankiText(text: string, options: { furigana?: FuriganaPart[]; bold?: { start: number; end: number } } = {}): string {
  const { furigana, bold } = options;
  // Eckige Klammern aus dem Untertitel hielte Anki für eine Lesung
  const plain = furigana ? text.replaceAll("[", "［").replaceAll("]", "］") : text;
  const parts = new Map((furigana ?? []).map((part) => trimKana(text, part)).map((part) => [part.start, part]));

  let html = "";
  let open = false;
  for (let i = 0; i < text.length; ) {
    if (bold && !open && i >= bold.start && i < bold.end) {
      html += "<b>";
      open = true;
    }
    const part = parts.get(i);
    const next = part?.end ?? i + 1;
    html += part ? `${i > 0 ? " " : ""}${escapeHtml(plain.slice(i, next))}[${escapeHtml(part.reading)}]` : escapeHtml(plain[i]);
    i = next;
    if (open && i >= bold!.end) {
      html += "</b>";
      open = false;
    }
  }
  return html;
}
