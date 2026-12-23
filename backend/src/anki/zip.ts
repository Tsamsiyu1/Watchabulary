import { crc32, deflateRawSync } from "node:zlib";

/** Mehr Einträge und mehr Bytes fasst ein ZIP ohne die Erweiterung ZIP64 nicht. */
export const MAX_ZIP_ENTRIES = 65_535;
export const MAX_ZIP_BYTES = 0xffff_ffff;

/**
 * Kleinstes gültiges ZIP, Namen ohne Sonderzeichen. Die Teile gehören in der Reihenfolge der Aufrufe hintereinander in die Datei,
 * das Verzeichnis (`end`) zuletzt.
 */
export function zipWriter() {
  const central: Buffer[] = [];
  let offset = 0;

  return {
    /** `compress: false` für Dateien, die schon gepackt sind (MP3, JPEG) */
    entry(name: string, content: Buffer, { compress = true } = {}): Buffer {
      const data = compress ? deflateRawSync(content) : content;
      // Ab der benötigten Version für beide Verzeichnisse gleich. Datum: 1.1.1980
      const shared = Buffer.alloc(26);
      shared.writeUInt16LE(20, 0);
      shared.writeUInt16LE(compress ? 8 : 0, 4);
      shared.writeUInt16LE(0x21, 8);
      shared.writeUInt32LE(crc32(content), 10);
      shared.writeUInt32LE(data.length, 14);
      shared.writeUInt32LE(content.length, 18);
      shared.writeUInt16LE(name.length, 22);

      const entry = Buffer.concat([Buffer.from("PK\x03\x04"), shared, Buffer.from(name), data]);
      if (central.length >= MAX_ZIP_ENTRIES || offset + entry.length > MAX_ZIP_BYTES) throw new Error("The file is too large for a ZIP archive");
      const rest = Buffer.alloc(14);
      rest.writeUInt32LE(offset, 10);
      central.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, rest, Buffer.from(name)]));
      offset += entry.length;
      return entry;
    },
    end(): Buffer {
      const directory = Buffer.concat(central);
      const end = Buffer.alloc(22);
      end.write("PK\x05\x06", "latin1");
      end.writeUInt16LE(central.length, 8);
      end.writeUInt16LE(central.length, 10);
      end.writeUInt32LE(directory.length, 12);
      end.writeUInt32LE(offset, 16);
      return Buffer.concat([directory, end]);
    },
  };
}
