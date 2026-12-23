import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseBook } from "../src/lib/books/parse.js";
import { splitSentences } from "../src/lib/books/sentences.js";
import { epub, PNG } from "./helpers/books.js";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

describe("Sätze", () => {
  it("trennt an Satzzeichen und lässt kurze wörtliche Rede ganz", () => {
    expect(splitSentences("雨が降った。彼は走った！「誰？ 猫だ。」と言った。")).toEqual(["雨が降った。", "彼は走った！", "「誰？ 猫だ。」と言った。"]);
  });
});

describe("EPUB", () => {
  it("liest Titel, Autor, Titelbild, Kapitel und Furigana", () => {
    const book = parseBook(epub({ cover: PNG }));
    expect(book).toMatchObject({ title: "テストの本", author: "テスト作家", cover: { contentType: "image/png" } });
    expect(book.chapters.map((chapter) => chapter.title)).toEqual(["第一章", "第二章"]);
    // Die Lesung steht nicht im Satz
    expect(book.chapters[0].sentences).toContain("「目暮さん、猫が好きですか？」と聞いた。");
    expect(book.readings.get("目暮")).toBe("めぐれ");
  });

  it("findet Kapitel ohne Inhaltsverzeichnis an den Überschriften", () => {
    expect(parseBook(epub({ toc: false })).chapters.map((chapter) => chapter.title)).toEqual(["第一章", "第二章"]);
  });

  it("lehnt kopiergeschützte, beschädigte und fremde Dateien ab", () => {
    const encryption = `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><CipherData><CipherReference URI="OEBPS/text/c1.xhtml"/></CipherData></EncryptedData></encryption>`;
    expect(() => parseBook(epub({ files: { "META-INF/encryption.xml": encryption } }))).toThrow(/copy-protected/);
    expect(() => parseBook(epub().subarray(0, 300))).toThrow(/damaged/);
    expect(() => parseBook(epub({ files: { "META-INF/container.xml": "<container/>" } }))).toThrow(/not a valid EPUB/);
    expect(() => parseBook(Buffer.from("Nur Text"))).toThrow(/Only EPUB and MOBI/);
  });
});

describe("MOBI", () => {
  const titles = [/^第一章.雨の図書館$/, /^第二章.約束の手紙$/, /^第三章.朝の駅$/];

  it.each(["library.azw3", "library-hybrid.mobi", "library-mobi6.mobi"])("liest %s", (name) => {
    const book = parseBook(fixture(name));
    expect(book).toMatchObject({ title: "雨の日の図書館", author: "テスト作家", cover: { contentType: expect.stringMatching(/^image\/(jpeg|png)$/) } });
    expect(book.chapters).toHaveLength(3);
    book.chapters.forEach((chapter, index) => expect(chapter.title).toMatch(titles[index]));
    expect(book.chapters[0].sentences).toContain("窓の外では静かに雨が降っている。");
    expect(book.chapters[2].sentences).toContain("雨はもう止んで、空は明るくなっていた。");
  });

  it("nimmt Furigana aus KF8 als Lesung", () => {
    const book = parseBook(fixture("library-hybrid.mobi"));
    expect(book.readings.get("図書館")).toBe("としょかん");
    expect(book.chapters[0].sentences).toContain("その日、図書館には誰もいなかった。");
  });

  it("entpackt HUFF/CDIC", () => {
    const book = parseBook(huffmanBook());
    expect(book.chapters).toEqual([{ title: "第一章", sentences: ["第一章", "雨が降っている。", "雨が降っている。", "古い図書館の前に白い猫がいます。"] }]);
  });

  it("erkennt Kopierschutz und beschädigte Dateien", () => {
    expect(() => parseBook(huffmanBook({ encryption: 2 }))).toThrow(/copy-protected/);
    const file = Uint8Array.from(fixture("library-mobi6.mobi"));
    expect(() => parseBook(file.subarray(0, 900))).toThrow(/incomplete/);
  });
});

/**
 * MOBI 6 mit Huffman-Komprimierung, die calibre nicht schreibt. Die Codes 0x01 bis 0xff sind 8 Bit lang und stehen für
 * den Ausdruck 255 - Code. Mit 0x00 beginnen 9 Bit lange, sie stehen für die Ausdrücke 3 und 4.
 */
function huffmanBook({ encryption = 0 } = {}): Uint8Array {
  const u16 = (value: number) => [value >> 8, value & 0xff];
  const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];
  const phrases: { data: Uint8Array; ready: boolean }[] = [
    { data: Buffer.from("<h1>第一章</h1><p>"), ready: true },
    { data: Buffer.from("雨が降っている。"), ready: true },
    // Selbst verpackt: zweimal Ausdruck 1
    { data: Uint8Array.from([254, 254]), ready: false },
    { data: Buffer.from("</p>"), ready: true },
    { data: Buffer.from("古い図書館の前に白い猫がいます。"), ready: true },
  ];

  const quick = Array.from({ length: 256 }, (_, first) => u32(first === 0 ? 8 : ((255 << 8) | 0x80 | 8) >>> 0)).flat();
  // Kleinster und größter Wert je Codelänge 1 bis 32
  const long = Array.from({ length: 32 }, (_, i) => (i === 7 ? [...u32(1), ...u32(255)] : i === 8 ? [...u32(0), ...u32(4)] : [...u32(0), ...u32(0)])).flat();
  const huff = [...Buffer.from("HUFF"), ...u32(24), ...u32(24), ...u32(24 + 1024), ...u32(0), ...u32(0), ...quick, ...long];

  let offset = phrases.length * 2;
  const offsets = phrases.flatMap(({ data }) => {
    const at = u16(offset);
    offset += 2 + data.length;
    return at;
  });
  const cdic = [
    ...Buffer.from("CDIC"), ...u32(16), ...u32(phrases.length), ...u32(8), ...offsets,
    ...phrases.flatMap(({ data, ready }) => [...u16(data.length | (ready ? 0x8000 : 0)), ...data]),
  ];

  // Ausdrücke 0, 2 und 4, dann 3: 255, 253, 9 Bit "0", 9 Bit "1", aufgefüllt
  const text = [255, 253, 0b00000000, 0b00000000, 0b01000000];
  const header = new Uint8Array(248);
  const set = (at: number, bytes: number[]) => header.set(bytes, at);
  set(0, u16(17480));
  set(8, u16(1));
  set(12, u16(encryption));
  set(16, [...Buffer.from("MOBI")]);
  set(20, u32(232));
  set(28, u32(65001));
  set(36, u32(6));
  set(108, u32(0xffffffff));
  set(112, u32(2));
  set(116, u32(2));
  set(244, u32(0xffffffff));

  const records = [header, text, huff, cdic].map((data) => Uint8Array.from(data));
  let start = 78 + records.length * 8;
  const list = records.flatMap((data) => {
    const entry = [...u32(start), 0, 0, 0, 0];
    start += data.length;
    return entry;
  });
  const intro = new Uint8Array(78);
  intro.set(Buffer.from("BOOKMOBI"), 60);
  intro.set(u16(records.length), 76);
  return Buffer.concat([intro, Uint8Array.from(list), ...records]);
}
