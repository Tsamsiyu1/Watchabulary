import Database from "better-sqlite3";

/** Kleine Datei im Aufbau von WikDict (en-de.sqlite3): Wort, Eintrag, Übersetzungen mit " | " getrennt. */
export function wikdictFile(path: string) {
  const sqlite = new Database(path);
  sqlite.exec(`
    CREATE TABLE simple_translation (written_rep TEXT, trans_list TEXT, max_score REAL, rel_importance REAL);
    CREATE TABLE translation (lexentry TEXT, sense_num TEXT, sense TEXT, written_rep TEXT, trans_list TEXT, score REAL, is_good INTEGER, importance REAL);
  `);
  const translation = sqlite.prepare("INSERT INTO translation VALUES (?, ?, NULL, ?, ?, ?, 1, 0.5)");
  const rows: [string, string, string, string, number][] = [
    ["eng/run__Verb__1", "1", "run", "laufen | rennen", 50],
    ["eng/run__Verb__1", "2", "run", "betreiben | laufen", 10],
    ["eng/run__Noun__1", "1", "run", "Lauf", 20],
    ["eng/dog__Noun__1", "1", "dog", "Hund", 90],
    ["eng/quickly__Adverb__1", "1", "quickly", "schnell", 30],
    ["eng/German__Noun__1", "1", "German", "Deutsch", 30],
    ["eng/color__Noun__1", "1", "color", "Tinktur | Farbe", 40],
  ];
  for (const row of rows) translation.run(...row);
  const simple = sqlite.prepare("INSERT INTO simple_translation VALUES (?, ?, 1, 1)");
  for (const [word, list] of [["run", "laufen | rennen | Lauf"], ["dog", "Hund"], ["quickly", "schnell"], ["German", "Deutsch"], ["color", "Farbe | Tinktur | färben"], ["colour", "Couleur"]]) simple.run(word, list);
  sqlite.close();
}
