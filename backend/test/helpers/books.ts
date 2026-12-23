import { strToU8, zipSync } from "fflate";

/** Kleinstes gültiges PNG-Kopfstück, mehr prüft der Import nicht */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

export interface EpubOptions {
  title?: string;
  author?: string;
  /** Kapitel: Überschrift und Inhalt als HTML */
  chapters?: [string, string][];
  cover?: Uint8Array;
  /** Inhaltsverzeichnis weglassen */
  toc?: boolean;
  /** Weitere oder ersetzte Dateien */
  files?: Record<string, string>;
}

export const CHAPTERS: [string, string][] = [
  ["第一章", "<p>昨日パンを食べました。</p><p>「<ruby>目暮<rt>めぐれ</rt></ruby>さん、猫が好きですか？」と聞いた。</p>"],
  ["第二章", "<p>猫がいます。雨が降っている。</p><p>Copyright 2026</p><p>彼女は図書館で古い本を読みました。</p><p>それから家に帰りました。</p>"],
];

/** Baut ein EPUB 3 mit einem Kapitel je Datei. */
export function epub({ title = "テストの本", author = "テスト作家", chapters = CHAPTERS, cover, toc = true, files = {} }: EpubOptions = {}): Uint8Array {
  const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
  const ids = chapters.map((_, index) => `c${index + 1}`);
  const entries: Record<string, string | Uint8Array> = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>`,
    "OEBPS/book.opf": `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata><manifest>
      ${cover ? `<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>` : ""}
      ${toc ? `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` : ""}
      ${ids.map((id) => `<item id="${id}" href="text/${id}.xhtml" media-type="application/xhtml+xml"/>`).join("")}
      </manifest><spine>${ids.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`,
    ...(toc && {
      "OEBPS/nav.xhtml": page(`<nav epub:type="toc"><ol>${chapters.map(([name], i) => `<li><a href="text/${ids[i]}.xhtml">${name}</a></li>`).join("")}</ol></nav>`),
    }),
    ...(cover && { "OEBPS/cover.png": cover }),
    ...Object.fromEntries(chapters.map(([name, body], i) => [`OEBPS/text/${ids[i]}.xhtml`, page(`<h1>${name}</h1>${body}`)])),
    ...files,
  };
  return zipSync(Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, typeof data === "string" ? strToU8(data) : data])));
}

/** multipart/form-data mit einer Datei, auch binär */
export function upload(fields: Record<string, string>, file: { name: string; data: Uint8Array }) {
  const boundary = "----watchabulary-test";
  const head = Object.entries(fields)
    .map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
    .join("");
  const fileHead = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  return {
    payload: Buffer.concat([Buffer.from(head + fileHead), file.data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}
