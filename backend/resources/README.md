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
