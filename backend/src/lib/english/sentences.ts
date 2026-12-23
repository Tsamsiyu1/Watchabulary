const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** Danach endet der Satz nicht, obwohl ein Punkt steht: Mr. Holmes, J. Watson */
const ABBREVIATION = /(?:^|[\s("“‘'])(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|Capt|Col|Gen|Lt|Sgt|Rev|Hon|No|vs|e\.g|i\.e|[A-Z](?:\.[A-Z])*)\.\s*$/;

/** Zerlegt einen Absatz in Sätze. Was klein weitergeht, gehört noch dazu: “What?” he asked. */
export function splitEnglishSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  for (const { segment } of segmenter.segment(paragraph)) {
    const previous = sentences.at(-1);
    if (previous !== undefined && (ABBREVIATION.test(previous) || /^\p{Ll}/u.test(segment))) sentences[sentences.length - 1] = previous + segment;
    else sentences.push(segment);
  }
  return sentences.map((sentence) => sentence.trim()).filter(Boolean);
}
