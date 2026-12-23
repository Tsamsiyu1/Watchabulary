import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";

import type { LearningLanguage } from "../languages.js";

/**
 * Baut eine Datei, die Anki direkt öffnet (.apkg): ein ZIP mit einer SQLite-Datenbank im Schema 11. Das ist das
 * ältere Format, das jede Anki-Version samt AnkiDroid und AnkiMobile einliest.
 */
export const ankiFields = ["Word", "Reading", "Meaning", "Base form", "Grammar", "Sentence", "Sentence furigana", "Source", "Level"] as const;
export type AnkiField = (typeof ankiFields)[number];

export interface AnkiNote {
  /** Bleibt für dasselbe Wort immer gleich, damit ein neuer Export die Notiz aktualisiert statt verdoppelt */
  key: string;
  /** HTML */
  fields: Record<AnkiField, string>;
  tags: string[];
  /** null = neue Karte. `due`: Tage ab heute, negativ = überfällig */
  schedule: { due: number; interval: number; reps: number; lapses: number } | null;
}

// Feste IDs: Daran erkennt Anki beim nächsten Import Stapel und Notiztyp wieder. Der Notiztyp darf sich nur mit neuer ID ändern.
const PACKAGES: Record<LearningLanguage, { modelId: number; deckId: number; name: string; levelField: string }> = {
  ja: { modelId: 1_766_400_000_001, deckId: 1_766_400_000_002, name: "Watchabulary", levelField: "JLPT" },
  en: { modelId: 1_766_400_000_003, deckId: 1_766_400_000_004, name: "Watchabulary English", levelField: "CEFR" },
};
/** So weit liegt die Sammlung zurück, damit auch lange überfällige Karten einen positiven Tag haben */
const COLLECTION_AGE_DAYS = 3650;
const DAY_MS = 86_400_000;

const front = (lang: LearningLanguage) => `<div class="word" lang="${lang}">{{Word}}</div>
{{#Sentence}}<div class="sentence" lang="${lang}">{{Sentence}}</div>{{/Sentence}}`;
const back = (lang: LearningLanguage, levelField: string) => `<div class="word" lang="${lang}">{{furigana:Reading}}</div>
{{#Sentence furigana}}<div class="sentence" lang="${lang}">{{furigana:Sentence furigana}}</div>{{/Sentence furigana}}
<hr id="answer">
<div class="meaning">{{Meaning}}</div>
<div class="details">
{{#Base form}}<div>Base form: <span lang="${lang}">{{furigana:Base form}}</span></div>{{/Base form}}
{{#Grammar}}<div>{{Grammar}}</div>{{/Grammar}}
{{#${levelField}}}<div>${levelField} {{${levelField}}}</div>{{/${levelField}}}
{{#Source}}<div>{{Source}}</div>{{/Source}}
</div>`;
const CSS = `.card { font-family: sans-serif; font-size: 20px; text-align: center; }
.word { font-size: 44px; margin: 0.4em 0; }
.sentence { font-size: 24px; margin: 0.6em 0; }
.sentence b { color: #d97706; }
.meaning { margin: 0.6em 0; }
.details { font-size: 15px; opacity: 0.7; }`;

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null,
  dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null,
  dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null,
  tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null,
  usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null,
  reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null,
  flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null,
  lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn ON notes (usn);
CREATE INDEX ix_cards_usn ON cards (usn);
CREATE INDEX ix_revlog_usn ON revlog (usn);
CREATE INDEX ix_cards_nid ON cards (nid);
CREATE INDEX ix_cards_sched ON cards (did, queue, due);
CREATE INDEX ix_revlog_cid ON revlog (cid);
CREATE INDEX ix_notes_csum ON notes (csum);
`;

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

function model(language: LearningLanguage, modified: number) {
  const { modelId, deckId, name: modelName, levelField } = PACKAGES[language];
  return {
    id: modelId,
    name: modelName,
    type: 0,
    mod: modified,
    usn: -1,
    sortf: 0,
    did: deckId,
    flds: ankiFields.map((name, ord) => ({ name: name === "Level" ? levelField : name, ord, sticky: false, rtl: false, font: "Arial", size: 20, media: [] })),
    tmpls: [{ name: "Recognition", ord: 0, qfmt: front(language), afmt: back(language, levelField), bqfmt: "", bafmt: "", did: null }],
    css: CSS,
    latexPre: "",
    latexPost: "",
    req: [[0, "any", [0]]],
    tags: [],
    vers: [],
  };
}

const deck = (id: number, name: string, modified: number) => ({
  id,
  name,
  mod: modified,
  usn: -1,
  desc: "",
  dyn: 0,
  conf: 1,
  collapsed: false,
  browserCollapsed: false,
  extendNew: 0,
  extendRev: 0,
  newToday: [0, 0],
  revToday: [0, 0],
  lrnToday: [0, 0],
  timeToday: [0, 0],
});

const deckOptions = {
  id: 1,
  name: "Default",
  mod: 0,
  usn: 0,
  maxTaken: 60,
  autoplay: true,
  timer: 0,
  replayq: true,
  dyn: false,
  new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], order: 1, perDay: 20, separate: true },
  rev: { bury: true, ease4: 1.3, fuzz: 0.05, ivlFct: 1, maxIvl: 36500, minSpace: 1, perDay: 200 },
  lapse: { delays: [10], leechAction: 0, leechFails: 8, minInt: 1, mult: 0 },
};

/** `dayStart`: Beginn des heutigen Lerntags beim Nutzer */
export function buildAnkiPackage(
  notes: AnkiNote[],
  { language, dayStart, now = new Date() }: { language: LearningLanguage; dayStart: Date; now?: Date },
): Buffer {
  const { modelId, deckId, name: deckName } = PACKAGES[language];
  const db = new Database(":memory:");
  try {
    db.exec(SCHEMA);
    const modified = Math.floor(now.getTime() / 1000);
    db.prepare("INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, '{}')").run(
      Math.floor((dayStart.getTime() - COLLECTION_AGE_DAYS * DAY_MS) / 1000),
      now.getTime(),
      now.getTime(),
      JSON.stringify({ nextPos: notes.length + 1, curDeck: deckId, activeDecks: [deckId], curModel: modelId, sortType: "noteFld", estTimes: true, dueCounts: true }),
      JSON.stringify({ [modelId]: model(language, modified) }),
      JSON.stringify({ 1: deck(1, "Default", 0), [deckId]: deck(deckId, deckName, modified) }),
      JSON.stringify({ 1: deckOptions }),
    );

    const addNote = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')");
    const addCard = db.prepare("INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '')");
    db.transaction(() => {
      for (const [index, { key, fields, tags, schedule }] of notes.entries()) {
        // Anki nimmt Millisekunden als ID, Hauptsache eindeutig
        const id = now.getTime() + index;
        const { Word: word } = fields;
        addNote.run(
          id,
          sha1(key).slice(0, 16),
          modelId,
          modified,
          tags.length ? ` ${tags.join(" ")} ` : "",
          ankiFields.map((name) => fields[name].replaceAll("\x1f", "")).join("\x1f"),
          word,
          parseInt(sha1(word).slice(0, 8), 16),
        );
        if (schedule) {
          const due = Math.max(0, COLLECTION_AGE_DAYS + schedule.due);
          addCard.run(id, id, deckId, modified, 2, 2, due, schedule.interval, 2500, schedule.reps, schedule.lapses);
        } else {
          addCard.run(id, id, deckId, modified, 0, 0, index + 1, 0, 0, 0, 0);
        }
      }
    })();
    return zip({ "collection.anki2": db.serialize(), media: Buffer.from("{}") });
  } finally {
    db.close();
  }
}

/** Kleinstes gültiges ZIP, mehr als zwei Dateien ohne Sonderzeichen im Namen braucht es hier nicht. */
function zip(files: Record<string, Buffer>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(content);
    // Ab der benötigten Version für beide Verzeichnisse gleich. Datum: 1.1.1980
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(8, 4);
    shared.writeUInt16LE(0x21, 8);
    shared.writeUInt32LE(crc32(content), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(content.length, 18);
    shared.writeUInt16LE(name.length, 22);

    const start = Buffer.concat([Buffer.from("PK\x03\x04"), shared, Buffer.from(name), data]);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, rest, Buffer.from(name)]));
    local.push(start);
    offset += start.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
