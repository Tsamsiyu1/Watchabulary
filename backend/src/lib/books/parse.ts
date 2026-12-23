import { parseEpub } from "./epub.js";
import { isMobi, parseMobi } from "./mobi.js";
import { BookFileError, type Book } from "./types.js";

/** Formate, wie BookOrbit und Dateiendungen sie nennen. kepub ist EPUB für Kobo, azw und azw3 sind MOBI von Amazon. */
export const BOOK_FORMATS = ["epub", "kepub", "azw3", "mobi", "azw"];

const isZip = (file: Uint8Array) => file[0] === 0x50 && file[1] === 0x4b;

/** Liest ein Buch. Das Format wird am Inhalt erkannt. */
export function parseBook(file: Uint8Array): Book {
  try {
    if (isZip(file)) return parseEpub(file);
    if (isMobi(file)) return parseMobi(file);
  } catch (error) {
    throw error instanceof BookFileError ? error : new BookFileError("This book file is damaged and cannot be read");
  }
  throw new BookFileError("Only EPUB and MOBI files (also AZW and AZW3) can be imported");
}
