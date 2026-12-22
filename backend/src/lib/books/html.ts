import { Parser } from "htmlparser2";

import type { TextBlock } from "./types.js";

const BLOCKS = new Set(
  ("address article aside blockquote body br center caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr html " +
    "li main nav ol p pre section table tbody td tfoot th thead tr ul mbp:pagebreak").split(" "),
);
const HEADING = /^h[1-6]$/;
/** Inhalt ohne Lesetext. rp sind die Klammern um Furigana für alte Programme. */
const SKIPPED = new Set(["head", "script", "style", "svg", "math", "rp", "template"]);

/**
 * Zerlegt (X)HTML in Absätze ohne Auszeichnung. Furigana (`<ruby>目暮<rt>めぐれ</rt></ruby>`) gehören nicht zum Text,
 * sie landen in `readings`. Funktioniert auch mit einem Ausschnitt mitten aus einem Dokument.
 */
export function htmlBlocks(html: string, readings: Map<string, string>): TextBlock[] {
  const blocks: TextBlock[] = [];
  let text = "";
  let linked = 0;
  let anchors: string[] = [];
  let pageBreak = false;
  let skipped = 0;
  let headings = 0;
  let links = 0;
  let ruby: { base: string; reading: string } | null = null;
  let inReading = false;

  function flush() {
    // Zeilenumbrüche im Quelltext sind nur Layout. Zwischen japanischen Zeichen stünde sonst ein Leerzeichen.
    const clean = text
      .replace(/(?<=[^\x00-\x7f])[ \t]*[\r\n]\s*(?=[^\x00-\x7f])/g, "")
      .replace(/[\s\u00a0]+/g, " ")
      .replace(/[\u00ad\u200b\u2060\ufeff]/g, "")
      .trim();
    text = "";
    if (clean) {
      blocks.push({ text: clean, heading: headings > 0, linked: Math.min(linked, clean.length), anchors, pageBreak });
      anchors = [];
      pageBreak = false;
    }
    linked = 0;
  }

  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (SKIPPED.has(name)) skipped++;
        if (name === "br" && headings > 0) text += " ";
        else if (BLOCKS.has(name)) flush();
        for (const anchor of [attributes.id, attributes.name]) if (anchor) anchors.push(anchor);
        if (HEADING.test(name)) headings++;
        if (name === "mbp:pagebreak") pageBreak = true;
        // MOBI 6 verweist mit filepos statt href
        if (name === "a" && (attributes.href ?? attributes.filepos) !== undefined) links++;
        if (name === "ruby") ruby = { base: "", reading: "" };
        if (name === "rt") inReading = true;
      },
      ontext(data) {
        if (skipped > 0) return;
        if (inReading) {
          if (ruby) ruby.reading += data.trim();
          return;
        }
        if (ruby) ruby.base += data.trim();
        if (links > 0) linked += data.trim().length;
        text += data;
      },
      onclosetag(name) {
        if (SKIPPED.has(name)) skipped = Math.max(0, skipped - 1);
        if (name !== "br" && BLOCKS.has(name)) flush();
        if (HEADING.test(name)) headings = Math.max(0, headings - 1);
        if (name === "a") links = Math.max(0, links - 1);
        if (name === "rt") inReading = false;
        if (name === "ruby") {
          if (ruby?.base && ruby.reading && !readings.has(ruby.base)) readings.set(ruby.base, ruby.reading);
          ruby = null;
          inReading = false;
        }
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.end(html);
  flush();
  return blocks;
}
