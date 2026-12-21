# Watchabulary

Japanisch lernen mit den Untertiteln der Serien und Filme, die man sowieso schaut.
Eine SRT-Datei wird importiert, in Lerneinheiten zerlegt und mit Bedeutungen aus JMdict angereichert.
Danach lässt sich genau das Vokabular einer Episode lernen.

## Aufbau

```
backend/
  src/
    cli/                 Kommandozeilen-Werkzeuge (Import, Migrationen)
    db/                  Drizzle-Schema und Verbindung (SQLite)
    import/              Import von Untertiteln
    lib/japanese/        Tokenizer (Lindera + UniDic), Grammatik-Erkennung, JMdict
    lib/subtitles/       SRT/VTT-Parser, Bereinigung, Satz-Kontext
    users/               Nutzereinstellungen (Lernmodus)
    vocabulary/          Vokabellisten pro Episode
  test/                  Vitest
  drizzle/               SQL-Migrationen
data/                    Lokale Daten (nicht im Git): Datenbank, JMdict
```

## Lernmodus: Formen oder Grundformen

Jede Vokabel wird doppelt erfasst:

- **Grundform** (`lemmas`), z. B. 食べる, mit Lesung und Bedeutungen
- **Form** (`word_forms`), so wie sie im Text steht, z. B. 食べました, mit erkannter Grammatik (`höflich · Vergangenheit`)

Pro Nutzer ist einstellbar (`users.learning_mode`), ob jede Form einzeln (`form`, Standard) oder nur die Grundform (`lemma`) gelernt wird.
`getEpisodeVocabulary()` liefert die Liste einer Episode im jeweiligen Modus.

## Tokenizer

Die Zerlegung in Wörter übernimmt [Lindera](https://github.com/lindera/lindera) mit dem eingebetteten UniDic-Wörterbuch (`lindera-wasm-unidic-nodejs`).
UniDic liefert pro Wort Grundform, Lesung und Konjugationsform, erkennt viele Eigennamen und läuft ohne externe Dienste.
Lesungen werden in dieser Reihenfolge gesetzt: UniDic (passend zum Kontext), JMdict, Furigana aus dem Untertitel.

## Einrichtung

```bash
npm install
npm run db:migrate -w backend
```

### Wörterbuch (JMdict)

Für Bedeutungen und Lesungen wird [jmdict-simplified](https://github.com/scriptin/jmdict-simplified) benötigt.
Die Datei `jmdict-all-*.json` (enthält auch deutsche Bedeutungen) nach `data/jmdict/` legen.
Beim ersten Import wird daraus ein Index unter `data/jmdict/db` gebaut, das dauert einige Minuten.

Optional, aber für Anime sehr nützlich: `jmnedict-all-*.json` (Namenswörterbuch) aus demselben Release ebenfalls nach `data/jmdict/` legen.
Dann bekommen auch Figuren- und Ortsnamen Lesung und Erklärung (z. B. 目暮 → めぐれ, „Megure (Nachname)“).
JMnedict wird nur gefragt, wenn JMdict ein Nomen nicht kennt.

Die neueste passende Datei im Ordner wird automatisch gefunden, ein Update braucht keine Konfiguration.

Pfade lassen sich über Umgebungsvariablen anpassen:

| Variable | Standard |
| --- | --- |
| `DATA_DIR` | `data/` |
| `DATABASE_PATH` | `$DATA_DIR/watchabulary.db` |
| `JMDICT_JSON_PATH` | neueste `$DATA_DIR/jmdict/jmdict-all-*.json` |
| `JMDICT_DB_PATH` | `$DATA_DIR/jmdict/db` |
| `JMNEDICT_JSON_PATH` | neueste `$DATA_DIR/jmdict/jmnedict-*.json` |
| `JMNEDICT_DB_PATH` | `$DATA_DIR/jmdict/jmnedict-db` |
| `MEANING_LANGUAGES` | `ger,eng` |

## Untertitel importieren

Unterstützt werden SRT, WebVTT und ASS/SSA (das übliche Format in Anime-MKVs). Das Format wird am Inhalt erkannt.
Zeilen ohne japanische Schrift (z. B. Romaji oder Übersetzungen) werden übersprungen.

```bash
npm run import -w backend -- /pfad/zur/datei.ass --title "Detektiv Conan" --season 1 --episode 1
```

Eingebettete Spuren aus einer MKV lassen sich z. B. mit ffmpeg herausziehen (`ffmpeg -i folge.mkv -map 0:s:0 folge.ass`).
Später holt Watchabulary sie direkt über die Jellyfin-API.

Optionen: `--type anime|series|movie`, `--unit-title "..."`, `--replace` (Episode neu importieren), `--no-dictionary` (ohne JMdict).
Der Import läuft in einer Transaktion: Bricht er ab, bleibt die Datenbank unverändert.

## Tests

```bash
npm test
npm run typecheck
```
