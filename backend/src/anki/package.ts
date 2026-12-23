import Database from "better-sqlite3";
import { createHash } from "node:crypto";

import type { LearningLanguage } from "../languages.js";
import { zipWriter } from "./zip.js";

/**
 * Baut eine Datei, die Anki direkt öffnet (.apkg): ein ZIP mit einer SQLite-Datenbank im Schema 11. Das ist das
 * ältere Format, das jede Anki-Version samt AnkiDroid und AnkiMobile einliest.
 */
export const ankiFields = ["Word", "Reading", "Meaning", "Base form", "Grammar", "Sentence", "Sentence furigana", "Source", "Level", "Audio", "Image"] as const;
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

// Feste IDs: Daran erkennt Anki beim nächsten Import Stapel und Notiztyp wieder. Auch mit neuen Feldern behält der Notiztyp seine ID,
// nur dann kann Anki vorhandene Notizen umstellen („Merge notetypes“). Jede solche Änderung kostet Nutzer aber diesen Schritt.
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
</div>
{{#Image}}<div class="image">{{Image}}</div>{{/Image}}
{{Audio}}`;
const CSS = `.card { font-family: sans-serif; font-size: 20px; text-align: center; }
.word { font-size: 44px; margin: 0.4em 0; }
.sentence { font-size: 24px; margin: 0.6em 0; }
.sentence b { color: #d97706; }
.meaning { margin: 0.6em 0; }
.details { font-size: 15px; opacity: 0.7; }
.image { margin: 0.8em 0; }
.image img { max-width: 100%; border-radius: 8px; }`;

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

export interface CollectionOptions {
  language: LearningLanguage;
  /** Beginn des heutigen Lerntags beim Nutzer */
  dayStart: Date;
  now?: Date;
}

/** Fertige Datei ohne Ton und Bild. Mit beidem entsteht sie Stück für Stück in media-export.ts. */
export function buildAnkiPackage(notes: AnkiNote[], options: CollectionOptions): Buffer {
  const zip = zipWriter();
  return Buffer.concat([zip.entry("collection.anki2", buildCollection(notes, options)), zip.entry("media", Buffer.from("{}")), zip.end()]);
}

/** Die Datenbank mit Notizen, Karten und Stapel */
export function buildCollection(notes: AnkiNote[], { language, dayStart, now = new Date() }: CollectionOptions): Buffer {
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
    return db.serialize();
  } finally {
    db.close();
  }
}
