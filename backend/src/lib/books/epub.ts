import { unzipSync } from "fflate";
import { parseDocument, DomUtils } from "htmlparser2";

import type { LearningLanguage } from "../../languages.js";
import { isContentsPage, sectionsByHeading, toChapters } from "./chapters.js";
import { toCover } from "./cover.js";
import { htmlBlocks } from "./html.js";
import { BookFileError, type Book, type BookSection, type TextBlock } from "./types.js";

/** So viel Text darf ein Buch entpackt haben. Ein langer Roman hat 2 MB. */
const MAX_TEXT_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Damit werden nur Schriften verschleiert, der Text bleibt lesbar */
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

type XmlNode = ReturnType<typeof parseDocument>;

const parseXml = (text: string) => parseDocument(text, { xmlMode: true });
/** Elemente nach lokalem Namen, egal mit welchem Präfix (dc:title, opf:item) */
const all = (node: XmlNode, name: string) =>
  DomUtils.findAll((element) => element.name.split(":").at(-1)!.toLowerCase() === name.toLowerCase(), node.children);
type XmlElement = ReturnType<typeof all>[number];
const within = (element: XmlElement, name: string) =>
  DomUtils.findAll((child) => child.name.split(":").at(-1)!.toLowerCase() === name.toLowerCase(), element.children);
const textOf = (element: XmlElement | undefined) => (element ? DomUtils.textContent(element).replace(/\s+/g, " ").trim() : "");

const decodePath = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** Verweis aus einer Datei des Archivs: Pfad im Archiv und Sprungziel */
function resolveHref(from: string, href: string): { path: string; fragment: string | null } {
  const [target, fragment] = href.split("#", 2);
  const parts = target ? from.split("/").slice(0, -1) : from.split("/");
  for (const part of target ? decodePath(target).split("/") : []) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return { path: parts.join("/"), fragment: fragment ? decodePath(fragment) : null };
}

/** Entpackt nur die gewünschten Dateien, zusammen höchstens `limit` Bytes. */
function unzip(archive: Uint8Array, names: Set<string>, limit: number): Record<string, Uint8Array> {
  let total = 0;
  return unzipSync(archive, {
    filter({ name, originalSize }) {
      if (!names.has(name)) return false;
      total += originalSize;
      if (total > limit) throw new BookFileError("This book is too large");
      return true;
    },
  });
}

/** XHTML ist fast immer UTF-8, erlaubt ist auch UTF-16. */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const declared = /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/.exec(Buffer.from(bytes.subarray(0, 200)).toString("latin1"))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

interface TocEntry {
  title: string;
  path: string;
  fragment: string | null;
}

export function parseEpub(archive: Uint8Array, language: LearningLanguage): Book {
  const read = (names: string[], limit = MAX_TEXT_BYTES) => unzip(archive, new Set(names), limit);

  const meta = read(["META-INF/container.xml", "META-INF/encryption.xml"]);
  const container = meta["META-INF/container.xml"];
  const packagePath = container && all(parseXml(decode(container)), "rootfile")[0]?.attribs["full-path"];
  if (!packagePath) throw new BookFileError("This file is not a valid EPUB");
  const encrypted = encryptedPaths(meta["META-INF/encryption.xml"]);

  const packageFile = read([packagePath])[packagePath];
  if (!packageFile) throw new BookFileError("This file is not a valid EPUB");
  const opf = parseXml(decode(packageFile));

  const items = new Map(
    all(opf, "item").flatMap((item) => {
      const { id, href, properties = "" } = item.attribs;
      if (!id || !href) return [];
      return [[id, { path: resolveHref(packagePath, href).path, type: item.attribs["media-type"] ?? "", properties: properties.split(/\s+/) }] as const];
    }),
  );
  const nav = [...items.values()].find((item) => item.properties.includes("nav"))?.path;
  const ncx = (items.get(all(opf, "spine")[0]?.attribs.toc ?? "") ?? [...items.values()].find((item) => item.type === "application/x-dtbncx+xml"))?.path;
  const spine = all(opf, "itemref").flatMap(({ attribs }) => {
    const item = items.get(attribs.idref ?? "");
    return item && attribs.linear !== "no" && item.path !== nav && /html|xml/.test(item.type) && !item.type.includes("svg") ? [item.path] : [];
  });
  if (spine.some((path) => encrypted.has(path))) throw new BookFileError("This book is copy-protected (DRM) and cannot be read");

  const files = read([...spine, nav, ncx].filter((path) => path !== undefined));
  const readings = new Map<string, string>();
  const pages = [...new Set(spine)].flatMap((path) => {
    const bytes = files[path];
    if (!bytes) return [];
    const blocks = htmlBlocks(decode(bytes), readings);
    return isContentsPage(blocks) ? [] : [{ path, blocks }];
  });
  const toc = nav && files[nav] ? navEntries(nav, decode(files[nav])) : [];
  if (toc.length === 0 && ncx && files[ncx]) toc.push(...ncxEntries(ncx, decode(files[ncx])));

  return {
    title: textOf(all(opf, "title")[0]) || null,
    author: all(opf, "creator").map(textOf).filter(Boolean).join(", ") || null,
    cover: findCover(),
    chapters: toChapters(sectionsByToc(pages, toc) ?? sectionsByHeading(pages.map((page) => page.blocks)), language),
    readings,
  };

  function findCover() {
    const named = all(opf, "meta").find((element) => element.attribs.name === "cover")?.attribs.content;
    const item =
      [...items.values()].find((entry) => entry.properties.includes("cover-image")) ??
      items.get(named ?? "") ??
      [...items].find(([id, entry]) => entry.type.startsWith("image/") && /cover/i.test(id))?.[1];
    if (!item || encrypted.has(item.path)) return null;
    try {
      return toCover(read([item.path], MAX_IMAGE_BYTES)[item.path]);
    } catch {
      // Ohne Titelbild lässt sich trotzdem lernen
      return null;
    }
  }
}

function encryptedPaths(file: Uint8Array | undefined): Set<string> {
  if (!file) return new Set();
  return new Set(
    all(parseXml(decode(file)), "EncryptedData").flatMap((entry) => {
      if (FONT_OBFUSCATION.has(within(entry, "EncryptionMethod")[0]?.attribs.Algorithm ?? "")) return [];
      return within(entry, "CipherReference").map((reference) => decodePath(reference.attribs.URI ?? ""));
    }),
  );
}

/** Inhaltsverzeichnis von EPUB 3 */
function navEntries(path: string, xhtml: string): TocEntry[] {
  const lists = all(parseXml(xhtml), "nav");
  const toc = lists.find((nav) => (nav.attribs["epub:type"] ?? "").split(/\s+/).includes("toc")) ?? lists[0];
  if (!toc) return [];
  return within(toc, "a").flatMap((link) => (link.attribs.href ? [{ title: withoutReadings(link), ...resolveHref(path, link.attribs.href) }] : []));
}

/** Überschrift ohne Furigana */
function withoutReadings(element: XmlElement): string {
  for (const reading of [...within(element, "rt"), ...within(element, "rp")]) DomUtils.removeElement(reading);
  return textOf(element);
}

/** Inhaltsverzeichnis von EPUB 2 */
function ncxEntries(path: string, xml: string): TocEntry[] {
  return all(parseXml(xml), "navPoint").flatMap((point) => {
    const src = within(point, "content")[0]?.attribs.src;
    return src ? [{ title: textOf(within(point, "text")[0]), ...resolveHref(path, src) }] : [];
  });
}

/** Teilt den Text an den Stellen, auf die das Inhaltsverzeichnis zeigt. null, wenn es weniger als zwei davon gibt. */
function sectionsByToc(pages: { path: string; blocks: TextBlock[] }[], toc: TocEntry[]): BookSection[] | null {
  const sections: BookSection[] = [{ title: null, blocks: [] }];
  /** Überschrift einer Seite ohne Text, oft ein Bild. Das Kapitel beginnt dann auf der nächsten. */
  let waiting: string | null = null;
  for (const { path, blocks } of pages) {
    const starts = new Map<number, string>();
    if (waiting !== null) starts.set(0, waiting);
    for (const entry of toc.filter((candidate) => candidate.path === path)) {
      const at = entry.fragment === null ? 0 : blocks.findIndex((block) => block.anchors.includes(entry.fragment!));
      starts.set(Math.max(at, 0), entry.title);
    }
    waiting = blocks.length === 0 ? (starts.get(0) ?? null) : null;
    for (const [index, block] of blocks.entries()) {
      const title = starts.get(index);
      if (title !== undefined) sections.push({ title, blocks: [] });
      sections.at(-1)!.blocks.push(block);
    }
  }
  return sections.length > 2 ? sections : null;
}
