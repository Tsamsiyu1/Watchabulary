import { isNoiseLine } from "../subtitles/clean.js";
import type { LearningLanguage } from "../../languages.js";
import { splitEnglishSentences } from "../english/sentences.js";
import { isLineIn } from "../text-language.js";
import { splitSentences } from "./sentences.js";
import type { BookChapter, BookSection, TextBlock } from "./types.js";

/** Abschnitte mit weniger Zeichen sind kein eigenes Kapitel, z. B. das Titelblatt eines Teils */
const MIN_CHAPTER_LENGTH = 30;
const MAX_TITLE_LENGTH = 200;

/** Inhaltsverzeichnis im Text: besteht fast nur aus Verweisen */
export function isContentsPage(blocks: TextBlock[]): boolean {
  const total = blocks.reduce((sum, block) => sum + block.text.length, 0);
  const linked = blocks.reduce((sum, block) => sum + block.linked, 0);
  return blocks.filter((block) => block.linked > 0).length >= 3 && linked > total * 0.7;
}

const CONTENTS_HEADING = /^(目次|もくじ|(table of )?contents)$/i;

/** Lässt Inhaltsverzeichnisse mitten im Text weg: drei oder mehr Absätze hintereinander, die nur aus Verweisen bestehen. */
function withoutContents(blocks: TextBlock[]): TextBlock[] {
  const isLink = (block: TextBlock | undefined) => block !== undefined && block.linked > block.text.length * 0.7;
  const result: TextBlock[] = [];
  for (let i = 0; i < blocks.length; ) {
    let end = i;
    while (isLink(blocks[end])) end++;
    if (end - i >= 3) i = end;
    if (i < blocks.length) result.push(blocks[i++]);
  }
  return result.filter((block) => !CONTENTS_HEADING.test(block.text));
}

/**
 * Für Bücher ohne brauchbares Inhaltsverzeichnis: Jede Datei bzw. Seite mit einer Überschrift beginnt ein Kapitel, die
 * übrigen gehören zum vorigen. Ohne jede Überschrift bleibt jede für sich.
 */
export function sectionsByHeading(parts: TextBlock[][]): BookSection[] {
  const readable = parts.filter((blocks) => blocks.length > 0 && !isContentsPage(blocks));
  const titles = readable.map((blocks) => blocks.slice(0, 3).find((block) => block.heading)?.text ?? null);
  const anyTitle = titles.some((title) => title !== null);
  const sections: BookSection[] = [];
  for (const [index, blocks] of readable.entries()) {
    const previous = sections.at(-1);
    if (anyTitle && titles[index] === null && previous) previous.blocks.push(...blocks);
    else sections.push({ title: titles[index], blocks: [...blocks] });
  }
  return sections;
}

/** Zerlegt die Abschnitte in Sätze. Ohne Text in der Sprache des Buchs bleibt von einem Abschnitt nichts übrig. */
export function toChapters(sections: BookSection[], language: LearningLanguage): BookChapter[] {
  const split = language === "en" ? splitEnglishSentences : splitSentences;
  const chapters: BookChapter[] = [];
  let waiting: string[] = [];
  /** Titelblatt vor dem ersten Kapitel, zählt nur, wenn sonst nichts im Buch steht */
  const titlePage: string[] = [];
  for (const { title, blocks } of sections) {
    const sentences = withoutContents(blocks).flatMap((block) => split(block.text)).filter((text) => isLineIn(language, text) && !isNoiseLine(text));
    if (sentences.length === 0) continue;
    if (sentences.join("").length < MIN_CHAPTER_LENGTH) {
      if (title === null && chapters.length === 0) titlePage.push(...sentences);
      else waiting.push(...sentences);
      continue;
    }
    chapters.push({ title: title?.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH) || null, sentences: [...waiting, ...sentences] });
    waiting = [];
  }
  if (chapters.length === 0) waiting.unshift(...titlePage);
  if (waiting.length > 0) {
    const last = chapters.at(-1);
    if (last) last.sentences.push(...waiting);
    else chapters.push({ title: null, sentences: waiting });
  }
  return chapters;
}
