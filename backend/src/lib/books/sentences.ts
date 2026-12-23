const OPENING = "「『（(［[【〈《〔“";
const CLOSING = "」』）)］]】〉》〕”";
const END = /[。！？!?｡]/;
/** Was noch zum beendeten Satz gehört, z. B. 本当に！？ */
const TRAILING = /[。！？!?｡…‥―—～〜♪♥♡]/;
/** Ab so vielen Zeichen wird auch innerhalb einer Rede getrennt, sonst passt der Satz nicht auf eine Lernkarte */
const LONG = 90;

/**
 * Zerlegt einen japanischen Absatz in Sätze. Wörtliche Rede bleibt möglichst ganz: 「待って。行く！」と言った。 ist ein Satz. Nur
 * lange Reden werden auch an den Satzzeichen darin getrennt.
 */
export function splitSentences(paragraph: string): string[] {
  return split(paragraph, false).flatMap((sentence) => (sentence.length > LONG ? split(sentence, true) : [sentence]));
}

function split(text: string, insideQuotes: boolean): string[] {
  const sentences: string[] = [];
  let depth = 0;
  let start = 0;
  const cut = (end: number) => {
    const sentence = text.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (OPENING.includes(char)) depth++;
    else if (CLOSING.includes(char)) depth = Math.max(0, depth - 1);
    else if (END.test(char)) {
      while (i + 1 < text.length && TRAILING.test(text[i + 1])) i++;
      const closes = CLOSING.includes(text[i + 1] ?? " ");
      if (!closes && (depth === 0 || insideQuotes)) cut(i + 1);
    }
  }
  cut(text.length);
  return sentences;
}
