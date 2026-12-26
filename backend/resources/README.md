# Mitgelieferte Daten

## jlpt.csv

JLPT-Stufe (N5 bis N1) je JMdict-Eintrag, Spalten `jmdict_id,level,kanji,kana`.
Kommt ein Wort in mehreren Listen vor, gilt die leichtere Stufe.

Quelle: [yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab) von stephenmk
(JMdict-IDs zugeordnet), basierend auf den JLPT-Listen von
[Jonathan Waller](http://www.tanos.co.uk/jlpt/) (CC BY).
Lizenz: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Diese Datei
ist eine Bearbeitung (nur ID, Stufe und Schreibweise, ohne Definitionen) und steht
unter derselben Lizenz.

Es gibt keine offiziellen JLPT-Wortlisten. Die Listen sind eine fundierte Schätzung
und entsprechen dem, was z. B. jisho.org anzeigt.

## cefr.csv

CEFR-Stufe (A1 bis C2) je englischem Wort, Spalten `base_form,pos,level`.
Kommt ein Wort mehrfach mit derselben Wortart vor, gilt die leichtere Stufe.

Quelle: [olp-en-cefrj](https://github.com/openlanguageprofiles/olp-en-cefrj), daraus zwei Listen, hier zusammengefasst
und auf die Wortarten der Textanalyse umgeschrieben:

- A1 bis B2: The CEFR-J Wordlist Version 1.5. Compiled by Yukio Tono, Tokyo University of Foreign Studies.
  Retrieved from http://www.cefr-j.org/download.html on 1/20/2020. Mit Quellenangabe frei nutzbar.
- C1 und C2: Octanove Vocabulary Profile C1/C2 1.0 von Octanove Labs,
  Lizenz [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Die Datei steht unter derselben Lizenz.

## kanjivg.json.gz

Striche von 6627 Kanji in Schreibreihenfolge: je Kanji eine Liste von SVG-Pfaden in einem Quadrat von 109 × 109.

Quelle: [KanjiVG](https://kanjivg.tagaini.net), Copyright (C) 2009/2010/2011 Ulrich Apel, Stand 28.11.2026 (Commit `9b39713`).
Lizenz: [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Diese Datei ist eine Bearbeitung
(nur die Pfade der Standardform, ohne Nummern, Radikale und Varianten) und steht unter derselben Lizenz.

Neu bauen aus einem Klon von [KanjiVG/kanjivg](https://github.com/KanjiVG/kanjivg):
`npm run build:kanjivg -w backend -- /pfad/zu/kanjivg`

## german-verbs.csv

Partizip, dritte Person, trennbare Vorsilbe und Befehl von 8376 deutschen Verben, für die Übersetzung japanischer Formen.

Quelle: [german-verbs-dict](https://www.npmjs.com/package/german-verbs-dict) 3.4.0 von Ludan Stoecklé, aus dem
[german-pos-dict](https://github.com/languagetool-org/german-pos-dict) (LanguageTool, Morphy von Wolfgang Lezius, korrekturen.de).
Lizenz: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Diese Datei ist eine Bearbeitung
(nur die genannten Formen, in neuer Rechtschreibung) und steht unter derselben Lizenz.

Neu bauen aus dem entpackten Paket: `npm run build:german-verbs -w backend -- /pfad/zu/german-verbs-dict/dist/verbs.json`
