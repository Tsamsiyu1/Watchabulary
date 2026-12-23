import type { LearningLanguage } from "../../languages.js";
import { sectionsByHeading, toChapters } from "./chapters.js";
import { toCover } from "./cover.js";
import { htmlBlocks } from "./html.js";
import { BookFileError, type Book, type TextBlock } from "./types.js";

/**
 * Liest MOBI, AZW und AZW3 (Kindle). Alle sind eine Palm-Datenbank aus nummerierten Datensätzen. Der Text liegt
 * komprimiert in den ersten davon, entweder als ein HTML-Dokument (MOBI 6) oder in Bausteinen, die erst
 * zusammengesetzt werden müssen (KF8, AZW3). Manche Dateien enthalten beides, dann zählt KF8, denn dort stehen
 * Furigana als solche im Text.
 *
 * Aufbau: https://wiki.mobileread.com/wiki/MOBI und KindleUnpack
 */
const MAX_TEXT_BYTES = 100 * 1024 * 1024;
const NONE = 0xffffffff;

const u8 = (data: Uint8Array, at: number) => data[at] ?? 0;
const u16 = (data: Uint8Array, at: number) => (u8(data, at) << 8) | u8(data, at + 1);
const u32 = (data: Uint8Array, at: number) => ((u16(data, at) << 16) | u16(data, at + 2)) >>> 0;
const ascii = (data: Uint8Array, start: number, end: number) => Buffer.from(data.subarray(start, end)).toString("latin1");

export const isMobi = (file: Uint8Array) => ["BOOKMOBI", "TEXtREAd"].includes(ascii(file, 60, 68));

type Records = (index: number) => Uint8Array;

function openRecords(file: Uint8Array): Records {
  const count = u16(file, 76);
  // Abgebrochene Downloads fallen sonst nur durch fehlenden Text auf
  if (count === 0 || u32(file, 78 + (count - 1) * 8) >= file.length) throw new BookFileError("This MOBI file is incomplete");
  return (index) => {
    if (index < 0 || index >= count) throw new BookFileError("This MOBI file is damaged");
    const start = u32(file, 78 + index * 8);
    const end = index + 1 < count ? u32(file, 78 + (index + 1) * 8) : file.length;
    return file.subarray(start, end);
  };
}

interface Header {
  /** Erster Datensatz dieses Teils, bei Dateien mit beiden Fassungen beginnt KF8 weiter hinten */
  start: number;
  record: Uint8Array;
  version: number;
  decoder: TextDecoder;
  exth: Map<number, Uint8Array[]>;
}

function readHeader(records: Records, start: number): Header {
  const record = records(start);
  if (ascii(record, 16, 20) !== "MOBI") throw new BookFileError("This file is not a valid MOBI book");
  const length = u32(record, 20);
  return {
    start,
    record,
    version: u32(record, 36),
    decoder: new TextDecoder(u32(record, 28) === 65001 ? "utf-8" : u32(record, 28) === 932 ? "shift_jis" : "windows-1252"),
    exth: u32(record, 128) & 0x40 ? readExth(record.subarray(16 + length)) : new Map(),
  };
}

/** Angaben zum Buch: Nummer der Angabe → Werte */
function readExth(data: Uint8Array): Header["exth"] {
  const values: Header["exth"] = new Map();
  if (ascii(data, 0, 4) !== "EXTH") return values;
  let at = 12;
  for (let i = u32(data, 8); i > 0 && at + 8 <= data.length; i--) {
    const length = u32(data, at + 4);
    if (length < 8) break;
    const type = u32(data, at);
    values.set(type, [...(values.get(type) ?? []), data.subarray(at + 8, at + length)]);
    at += length;
  }
  return values;
}

export function parseMobi(file: Uint8Array, language: LearningLanguage): Book {
  const records = openRecords(file);
  const main = readHeader(records, 0);
  const boundary = main.exth.get(121)?.[0];
  let header = main;
  if (main.version < 8 && boundary && u32(boundary, 0) !== NONE) {
    try {
      const second = readHeader(records, u32(boundary, 0));
      if (second.version >= 8) header = second;
    } catch {
      // Kein KF8-Teil, dann bleibt es bei MOBI 6
    }
  }
  if (u16(main.record, 12) !== 0 || u16(header.record, 12) !== 0) {
    throw new BookFileError("This book is copy-protected (DRM) and cannot be read");
  }

  const raw = readText(records, header);
  const isKf8 = header.version >= 8;
  const { text, fragments, files } = isKf8 ? assembleKf8(records, header, raw) : { text: raw, fragments: [], files: [] };
  const readings = new Map<string, string>();
  const blocksOf = (start: number, end: number) => htmlBlocks(header.decoder.decode(text.subarray(start, end)), readings);

  const toc = readToc(records, header, fragments)
    .filter((entry) => entry.position < text.length)
    .map((entry) => ({ ...entry, position: tagStart(text, entry.position) }))
    .sort((a, b) => a.position - b.position)
    .filter((entry, index, list) => entry.position !== list[index + 1]?.position);
  const sections =
    toc.length > 1
      ? [{ title: null, position: 0 }, ...toc].map(({ title, position }, index) => ({
          title,
          blocks: blocksOf(position, toc[index]?.position ?? text.length),
        }))
      : sectionsByHeading(isKf8 ? files.map(({ start, end }) => blocksOf(start, end)) : splitPages(blocksOf(0, text.length)));

  const string = (type: number) => (main.exth.get(type) ?? []).map((value) => main.decoder.decode(value).trim()).filter(Boolean);
  const nameAt = u32(main.record, 84);
  const name = main.decoder.decode(main.record.subarray(nameAt, nameAt + u32(main.record, 88))).trim();
  return {
    title: string(503)[0] ?? (name || null),
    author: string(100).join(", ") || null,
    cover: findCover(records, main),
    chapters: toChapters(sections, language),
    readings,
  };
}

function findCover(records: Records, main: Header) {
  const offset = main.exth.get(201)?.[0];
  const firstImage = u32(main.record, 108);
  if (!offset || u32(offset, 0) === NONE || firstImage === NONE) return null;
  try {
    return toCover(records(firstImage + u32(offset, 0)));
  } catch {
    return null;
  }
}

/** Beginn des Elements, wenn die Stelle mitten in einem Tag liegt */
function tagStart(text: Uint8Array, position: number): number {
  for (let at = position; at >= Math.max(0, position - 2000); at--) {
    if (text[at] === 0x3c) return at;
    if (text[at] === 0x3e && at < position) return position;
  }
  return position;
}

function splitPages(blocks: TextBlock[]): TextBlock[][] {
  const pages: TextBlock[][] = [[]];
  for (const block of blocks) {
    if (block.pageBreak) pages.push([]);
    pages.at(-1)!.push(block);
  }
  return pages;
}

// --- Text -----------------------------------------------------------------

function readText(records: Records, { start, record }: Header): Uint8Array {
  const compression = u16(record, 0);
  const headerLength = u32(record, 20);
  const flags = headerLength >= 228 ? u16(record, 242) : 0;
  const unpack =
    compression === 1 ? (data: Uint8Array) => data : compression === 2 ? unpackPalmDoc : compression === 17480 ? huffmanUnpacker(records, start, record) : null;
  if (!unpack) throw new BookFileError("This MOBI file uses an unknown compression");

  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 1; i <= u16(record, 8); i++) {
    const part = unpack(withoutTrailers(records(start + i), flags));
    total += part.length;
    if (total > MAX_TEXT_BYTES) throw new BookFileError("This book is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Hinter dem Text eines Datensatzes stehen Zusatzdaten, deren Länge am Ende steht. */
function withoutTrailers(data: Uint8Array, flags: number): Uint8Array {
  let end = data.length;
  for (let rest = flags >> 1; rest > 0; rest >>= 1) {
    if (!(rest & 1)) continue;
    let size = 0;
    for (const byte of data.subarray(Math.max(0, end - 4), end)) {
      if (byte & 0x80) size = 0;
      size = (size << 7) | (byte & 0x7f);
    }
    end = Math.max(0, end - size);
  }
  // Ein Zeichen, das über die Grenze des Datensatzes reicht, steht hier noch einmal
  if (flags & 1 && end > 0) end = Math.max(0, end - (data[end - 1] & 3) - 1);
  return data.subarray(0, end);
}

/** LZ77-Variante von PalmDOC */
function unpackPalmDoc(data: Uint8Array): Uint8Array {
  const output: number[] = [];
  for (let i = 0; i < data.length; ) {
    const byte = data[i++];
    if (byte >= 1 && byte <= 8) {
      for (let end = Math.min(i + byte, data.length); i < end; i++) output.push(data[i]);
    } else if (byte < 0x80) {
      output.push(byte);
    } else if (byte >= 0xc0) {
      output.push(0x20, byte ^ 0x80);
    } else {
      const pair = (byte << 8) | u8(data, i++);
      const distance = (pair >> 3) & 0x7ff;
      if (distance === 0 || distance > output.length) throw new BookFileError("This MOBI file is damaged");
      for (let count = (pair & 7) + 3; count > 0; count--) output.push(output[output.length - distance]);
    }
  }
  return Uint8Array.from(output);
}

/** HUFF/CDIC: Huffman-Codes, die für Textstücke aus einem Wörterbuch stehen. Die Stücke sind selbst so verpackt. */
function huffmanUnpacker(records: Records, start: number, record: Uint8Array) {
  const first = start + u32(record, 112);
  const huff = records(first);
  if (ascii(huff, 0, 4) !== "HUFF") throw new BookFileError("This MOBI file is damaged");
  const [quickAt, longAt] = [u32(huff, 8), u32(huff, 12)];
  const quick = Array.from({ length: 256 }, (_, i) => {
    const value = u32(huff, quickAt + i * 4);
    return { length: value & 0x1f, final: Boolean(value & 0x80), highest: value >>> 8 };
  });
  const lowest = [0, ...Array.from({ length: 32 }, (_, i) => u32(huff, longAt + i * 8))];
  const highest = [0, ...Array.from({ length: 32 }, (_, i) => u32(huff, longAt + i * 8 + 4))];

  const phrases: { data: Uint8Array; ready: boolean }[] = [];
  for (let i = 1; i < u32(record, 116); i++) {
    const cdic = records(first + i);
    if (ascii(cdic, 0, 4) !== "CDIC") throw new BookFileError("This MOBI file is damaged");
    const count = Math.min(2 ** u32(cdic, 12), u32(cdic, 8) - phrases.length);
    for (let j = 0; j < count; j++) {
      const at = 16 + u16(cdic, 16 + j * 2);
      const size = u16(cdic, at);
      phrases.push({ data: cdic.subarray(at + 2, at + 2 + (size & 0x7fff)), ready: Boolean(size & 0x8000) });
    }
  }

  /** 32 Bit ab einer Bitposition */
  const window = (data: Uint8Array, bit: number) => {
    const at = bit >> 3;
    const shift = bit & 7;
    return shift === 0 ? u32(data, at) : ((u32(data, at) << shift) | (u8(data, at + 4) >> (8 - shift))) >>> 0;
  };

  let produced = 0;
  const unpack = (data: Uint8Array, depth = 0): Uint8Array => {
    if (depth > 32) throw new BookFileError("This MOBI file is damaged");
    const parts: Uint8Array[] = [];
    for (let bit = 0; bit < data.length * 8; ) {
      const code = window(data, bit);
      let { length, final, highest: top } = quick[code >>> 24];
      if (length === 0) throw new BookFileError("This MOBI file is damaged");
      if (!final) {
        while (length < 32 && code >>> (32 - length) < lowest[length]) length++;
        top = highest[length];
      }
      bit += length;
      if (bit > data.length * 8) break;
      const phrase = phrases[top - (code >>> (32 - length))];
      if (!phrase) throw new BookFileError("This MOBI file is damaged");
      if (!phrase.ready) {
        phrase.data = unpack(phrase.data, depth + 1);
        phrase.ready = true;
      }
      produced += phrase.data.length;
      if (produced > MAX_TEXT_BYTES * 2) throw new BookFileError("This book is too large");
      parts.push(phrase.data);
    }
    return Buffer.concat(parts);
  };
  return (data: Uint8Array) => unpack(data);
}

// --- Verzeichnisse (INDX) -------------------------------------------------

interface IndexEntry {
  name: string;
  tags: Map<number, number[]>;
}

/** Zahl mit 7 Bit je Byte, das letzte Byte hat das oberste Bit gesetzt */
function variableNumber(data: Uint8Array, at: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    const byte = u8(data, at++);
    value = value * 128 + (byte & 0x7f);
    if (byte & 0x80) break;
  }
  return { value, next: at };
}

const bitCount = (value: number) => value.toString(2).replaceAll("0", "").length;

/** Verzeichnis ab Datensatz `index`: Einträge mit ihren Werten und dazu die Beschriftungen */
function readIndex(records: Records, index: number, decoder: TextDecoder): { entries: IndexEntry[]; label: (at: number) => string } {
  const head = records(index);
  if (ascii(head, 0, 4) !== "INDX") throw new BookFileError("This MOBI file is damaged");
  const pages = u32(head, 24);
  const tagx = head.subarray(u32(head, 4));
  if (ascii(tagx, 0, 4) !== "TAGX") throw new BookFileError("This MOBI file is damaged");
  const controlBytes = u32(tagx, 8);
  const definitions = Array.from({ length: (u32(tagx, 4) - 12) / 4 }, (_, i) => tagx.subarray(12 + i * 4, 16 + i * 4));

  const entries: IndexEntry[] = [];
  for (let page = 1; page <= pages; page++) {
    const data = records(index + page);
    const offsets = u32(data, 20);
    for (let i = 0; i < u32(data, 24); i++) {
      const at = u16(data, offsets + 4 + i * 2);
      const nameEnd = at + 1 + u8(data, at);
      entries.push({ name: ascii(data, at + 1, nameEnd), tags: readTags(data, nameEnd, controlBytes, definitions) });
    }
  }
  return {
    entries,
    label(at) {
      // Je Datensatz 64 KB
      const data = records(index + pages + 1 + Math.floor(at / 0x10000));
      const { value, next } = variableNumber(data, at % 0x10000);
      return decoder.decode(data.subarray(next, next + value)).trim();
    },
  };
}

function readTags(data: Uint8Array, start: number, controlBytes: number, definitions: Uint8Array[]): Map<number, number[]> {
  let control = start;
  let at = start + controlBytes;
  const planned: { tag: number; values?: number; bytes?: number }[] = [];
  for (const [tag, perEntry, mask, end] of definitions) {
    if (end & 1) {
      control++;
      continue;
    }
    let value = u8(data, control) & mask;
    if (value === 0) continue;
    if (value === mask && bitCount(mask) > 1) {
      const size = variableNumber(data, at);
      at = size.next;
      planned.push({ tag, bytes: size.value });
    } else {
      for (let shifted = mask; !(shifted & 1); shifted >>= 1) value >>= 1;
      planned.push({ tag, values: value * perEntry });
    }
  }
  const tags = new Map<number, number[]>();
  for (const { tag, values, bytes } of planned) {
    const list: number[] = [];
    const end = at + (bytes ?? 0);
    while (values === undefined ? at < end : list.length < values) {
      const number = variableNumber(data, at);
      list.push(number.value);
      at = number.next;
    }
    tags.set(tag, list);
  }
  return tags;
}

/** Inhaltsverzeichnis mit Stellen im (zusammengesetzten) Text */
function readToc(records: Records, { start, record, version, decoder }: Header, fragments: number[]): { title: string; position: number }[] {
  const index = u32(record, 244);
  if (u32(record, 20) < 232 || index === NONE) return [];
  try {
    const { entries, label } = readIndex(records, start + index, decoder);
    return entries.flatMap(({ tags }) => {
      const labelAt = tags.get(3)?.[0];
      const [fragment, offset = 0] = tags.get(6) ?? [];
      const position = version >= 8 && fragment !== undefined ? fragments[fragment] + offset : tags.get(1)?.[0];
      if (labelAt === undefined || position === undefined || Number.isNaN(position)) return [];
      return [{ title: label(labelAt), position }];
    });
  } catch {
    // Kaputtes Verzeichnis: Dann teilen die Überschriften im Text das Buch ein
    return [];
  }
}

/**
 * KF8 speichert jede Datei als Gerüst, gefolgt von den Stücken, die hineingehören. Zusammengesetzt ist der Text genauso
 * lang wie vorher, und die Stellen im Inhaltsverzeichnis beziehen sich darauf.
 */
function assembleKf8(records: Records, { start, record, decoder }: Header, raw: Uint8Array) {
  const flow = firstFlow(records, start, record, raw);
  const [fragmentIndex, skeletonIndex] = [u32(record, 248), u32(record, 252)];
  if (skeletonIndex === NONE) return { text: flow, fragments: [], files: [{ start: 0, end: flow.length }] };
  const pieces =
    fragmentIndex === NONE
      ? []
      : readIndex(records, start + fragmentIndex, decoder).entries.map(({ name, tags }) => ({ position: Number(name), length: tags.get(6)?.[1] ?? 0 }));

  const parts: Uint8Array[] = [];
  const files: { start: number; end: number }[] = [];
  let next = 0;
  for (const { tags } of readIndex(records, start + skeletonIndex, decoder).entries) {
    const count = tags.get(1)?.[0] ?? 0;
    const [begin = 0, length = 0] = tags.get(6) ?? [];
    let at = begin + length;
    let file: Uint8Array = flow.subarray(begin, at);
    for (const piece of pieces.slice(next, next + count)) {
      const insertAt = Math.min(Math.max(piece.position - begin, 0), file.length);
      file = Buffer.concat([file.subarray(0, insertAt), flow.subarray(at, at + piece.length), file.subarray(insertAt)]);
      at += piece.length;
    }
    next += count;
    files.push({ start: begin, end: begin + file.length });
    parts.push(file);
  }
  return { text: Buffer.concat(parts), fragments: pieces.map((piece) => piece.position), files };
}

/** Der erste Teil ist der Text, dahinter liegen Stylesheets und SVG-Bilder. */
function firstFlow(records: Records, start: number, record: Uint8Array, raw: Uint8Array): Uint8Array {
  const index = u32(record, 192);
  if (index === NONE) return raw;
  const table = records(start + index);
  return ascii(table, 0, 4) === "FDST" && u32(table, 8) > 1 ? raw.subarray(u32(table, 12), u32(table, 16)) : raw;
}
