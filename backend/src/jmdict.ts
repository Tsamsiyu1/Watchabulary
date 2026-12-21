import {
  setup,
  kanjiBeginning,
  readingBeginning,
  idsToWords,
} from "jmdict-simplified-node";

let db: any;

export async function initJmdict() {
  const result = await setup(
    "data/jmdict/db",
    "data/jmdict/jmdict-all-3.6.2.json",
    true,
  );

  db = result.db;
}

function matchesWordClass(
  partOfSpeech: string[],
  wordClass: string,
): boolean {
  switch (wordClass) {
    case "PRON":
      return partOfSpeech.includes("pn");

    case "PARTICLE":
      return partOfSpeech.includes("prt");

    case "NOUN":
      return partOfSpeech.includes("n");

    case "ADJ":
        return (
            partOfSpeech.includes("adj-i") ||
            partOfSpeech.includes("adj-na")
        );

    case "VERB":
      return (
        partOfSpeech.includes("vs-i") ||
        partOfSpeech.includes("v1") ||
        partOfSpeech.includes("v5r") ||
        partOfSpeech.includes("v5s")
      );

    case "AUX":
      return partOfSpeech.includes("aux-v");

    default:
      return false;
  }
}

export async function lookupWord(
  word: string,
  language: string,
  wordClass: string,
): Promise<string[]> {
  if (!db) {
    throw new Error(
      "JMdict has not been initialized. Call initJmdict() first.",
    );
  }

  const kanjiResults = await kanjiBeginning(db, word);
  const kanaResults = await readingBeginning(db, word);

  const results = [...kanjiResults, ...kanaResults];

  const exactMatches = results.filter(
    (entry, index, array) =>
      (
        entry.kanji?.some((k) => k.text === word) ||
        entry.kana?.some((k) => k.text === word)
      ) &&
      array.findIndex((other) => other.id === entry.id) === index,
  );

  const matchingEntries = exactMatches.filter((entry) =>
    entry.sense.some((sense) =>
      sense.partOfSpeech.some((pos) =>
        matchesWordClass([pos], wordClass),
      ),
    ),
  );

  const preferred = matchingEntries.flatMap((entry) =>
    entry.sense.flatMap((sense) =>
      sense.gloss
        .filter((gloss) => gloss.lang === language)
        .map((gloss) => gloss.text),
    ),
  );

  const meanings =
    preferred.length > 0
      ? preferred
      : matchingEntries.flatMap((entry) =>
          entry.sense.flatMap((sense) =>
            sense.gloss
              .filter((gloss) => gloss.lang === "eng")
              .map((gloss) => gloss.text),
          ),
        );

  return [...new Set(meanings)];
}

export async function closeJmdict() {
  if (db) {
    await db.close();
    db = undefined;
  }
}

export async function findExactCandidates(word: string) {
  if (!db) {
    throw new Error("JMdict has not been initialized.");
  }

  const kanjiIds = await kanjiBeginning(db, word, -1);
  const readingIds = await readingBeginning(db, word, -1);

  const entries = [...kanjiIds, ...readingIds];

  return entries
  .filter((entry) => {
    const exactKanji = entry.kanji.some(
      (kanji) => kanji.text === word,
    );

    const exactKana = entry.kana.some(
      (kana) => kana.text === word,
    );

    return exactKanji || exactKana;
  })
  .filter(
    (entry, index, array) =>
      array.findIndex((e) => e.id === entry.id) === index,
  );
}