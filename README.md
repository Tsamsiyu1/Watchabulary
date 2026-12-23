# Watchabulary

Japanisch oder Englisch lernen mit den Untertiteln der Serien und Filme, die man sowieso schaut, und mit den Büchern, die man liest.
Eine Untertiteldatei oder ein Buch (EPUB, MOBI) wird importiert, in Lerneinheiten zerlegt und mit Bedeutungen aus einem Wörterbuch angereichert.
Danach lässt sich genau das Vokabular einer Episode oder eines Kapitels lernen.

## Aufbau

```
frontend/                Vue 3 + TypeScript + Vite
backend/
  src/
    cli/                 Kommandozeilen-Werkzeuge (Import, Migrationen)
    anki/                Export als Anki-Stapel
    backup/              Lernstand sichern und wiederherstellen
    bookorbit/           Client für BookOrbit
    db/                  Drizzle-Schema und Verbindung (SQLite oder Postgres)
    import/              Import von Untertiteln und Büchern
    reminders/           Tägliche Erinnerung an fällige Karten (Web Push)
    media/               Serien, Filme, Episoden, Bücher
    server/              Fastify-API (und Auslieferung des Frontends)
    lib/books/           EPUB- und MOBI-Parser, Kapitel, Sätze
    lib/japanese/        Tokenizer (Lindera + UniDic), Grammatik-Erkennung, JMdict
    lib/english/         Tokenizer (winkNLP), Grundformen, WikDict
    kanji/               Kanji-Ansicht: KANJIDIC2, Strichfolge, eigene Wörter
    lib/subtitles/       SRT/VTT-Parser, Bereinigung, Satz-Kontext
    lists/               Eigene Vokabellisten, Export und Import als Datei
    users/               Nutzereinstellungen (Lernmodus), Benutzerverwaltung, Zugriff auf Medien
    vocabulary/          Vokabellisten pro Episode
  test/                  Vitest
  drizzle/               SQL-Migrationen für SQLite
  drizzle-postgres/      SQL-Migrationen für Postgres
data/                    Lokale Daten (nicht im Git): Datenbank, JMdict, WikDict
```

## Sprachen

Nach der ersten Anmeldung wählt jeder Nutzer zuerst seine eigene Sprache (Deutsch oder Englisch) und dann die Sprache, die er lernen will (Japanisch oder Englisch). Ändern lässt sich beides unter „Account“ → „Languages“. Englisch lernen geht vorerst nur mit Deutsch als eigener Sprache.

- Oberfläche, Bedeutungen und mit DeepL übersetzte Sätze erscheinen in der eigenen Sprache, ebenso Fehlermeldungen und die Erinnerungen auf dem Handy. Vor der Anmeldung zählt die Sprache des Browsers. Gibt es zu einem japanischen Wort keine deutsche Bedeutung, erscheint die englische.
- Diese Anleitung nennt Knöpfe und Bereiche mit ihrem englischen Namen, also „Account“ statt „Konto“.
- Anki-Stapel haben immer englische Feldnamen und Grammatik-Angaben. Andere Feldnamen wären für Anki ein anderer Kartentyp, und schon importierte Karten ließen sich nicht mehr aktualisieren.
- Bibliothek, Trainer, Statistik und Listen zeigen nur die Lernsprache. Beim Wechseln bleibt der Lernstand der anderen Sprache erhalten.
- Zur Auswahl stehen nur Lernsprachen, in denen es schon etwas zu lernen gibt, also Wörter aus importierten Titeln oder eigenen Listen. Auf einem neuen Server wählt der Admin deshalb zuerst nur seine eigene Sprache und die Lernsprache nach dem ersten Import.
- Unter „Server settings“ → „Languages“ legt ein Admin fest, welche Lernsprachen aktiv sind, mindestens eine. Wer eine abgeschaltete lernt, wählt neu. Titel und Lernstand bleiben und sind nach dem Einschalten wieder da.
- Beim Import legt ein Admin die Sprache fest. Dieselbe Serie kann es in beiden Sprachen geben, sie sind dann zwei Werke.
- Englische Wörter haben statt der JLPT-Stufe eine CEFR-Stufe (A1 bis C2). Übersicht, Wortlisten und „Learn“ arbeiten damit genauso. Die Listen sind CEFR-J und Octanove (siehe `backend/resources/README.md`).
- Wer vor Version 0.9 schon ein Konto hatte, lernt unverändert Japanisch mit englischen Bedeutungen.

Die Sprachen stehen in `backend/src/languages.ts` und `frontend/src/languages.ts`. Eine weitere Lernsprache braucht dort einen Eintrag und in `backend/src/lib/language-tools.ts` eine Textanalyse und ein Wörterbuch.

### Texte der Oberfläche

Im Code stehen die englischen Texte, sie sind zugleich der Schlüssel der Übersetzungen: `t("Save")`, mit Platzhaltern `t("Delete {name}?", { name })`, mit Einzahl und Mehrzahl `t("{n} word|{n} words", { n })`. Ein neuer Text braucht seine Übersetzung in `frontend/src/i18n/de.ts`, sonst schlägt die Typprüfung fehl. Der Server antwortet immer englisch, seine Meldungen übersetzt die Oberfläche mit `frontend/src/i18n/de-server.ts`. Ob dort eine fehlt, prüft ein Test.

Eine weitere Sprache für die Oberfläche braucht:

1. einen Eintrag in `nativeLanguages` in beiden `languages.ts`,
2. eine Datei wie `de.ts` samt `de-server.ts` und einen Eintrag in `loaders` und `locales` in `frontend/src/i18n/index.ts`,
3. die Texte der Erinnerung in `backend/src/reminders/reminders.ts`,
4. wenn möglich Bedeutungen in dieser Sprache, sonst erscheinen die englischen.

## Lernmodus: Formen oder Grundformen

Jede Vokabel wird doppelt erfasst:

- **Grundform** (`lemmas`), z. B. 食べる, mit Lesung und Bedeutungen
- **Form** (`word_forms`), so wie sie im Text steht, z. B. 食べました, mit erkannter Grammatik (`polite · past`)

Pro Nutzer ist einstellbar (`users.learning_mode`), ob jede Form einzeln (`form`, Standard) oder nur die Grundform (`lemma`) gelernt wird.
`getEpisodeVocabulary()` liefert die Liste einer Episode im jeweiligen Modus.

## Vokabeltrainer (Spaced Repetition)

Wörter mit dem Status „Learning“ landen im Trainer. Am einfachsten geht das über „+ Study“ auf dem Bild einer Serie, Staffel, Folge oder eines Films: Alle noch nicht bewerteten Vokabeln daraus kommen von selbst in den Trainer, auch die von Folgen, die später importiert werden. Noch einmal gedrückt, kommen Wörter, die nur deshalb dabei waren und noch nie dran waren, wieder heraus. Angefangene bleiben. „Review this series“, „Review this season“ bzw. „Review this episode“ fragt nur deren Wörter ab. Neue Wörter kommen immer in der Reihenfolge dran, in der sie in der Serie vorkommen, auch wenn sie einzeln oder später aufgenommen wurden. Auf der Karte stehen höchstens drei Beispielsätze. Kommt das Wort öfter vor, sind es drei zufällige, bei jeder Wiederholung andere; gewählte Folgen, gelernte Titel und Stellen mit Video gehen vor. Darunter kommen zuerst Sätze, in denen du alle anderen Wörter schon kennst (gelernt oder im Trainer über die Lernschritte hinaus), sonst die mit den wenigsten neuen Wörtern. Unter „Account“ lässt sich das mit „Order of new words“ ändern: „Easy words first“ sortiert die neuen Wörter der Serie, Staffel oder Folge nach JLPT-Stufe (N5 zuerst, Wörter ohne Stufe zuletzt, innerhalb einer Stufe wie in der Serie). „Most common words first“ beginnt mit denen, die dort am häufigsten vorkommen, ohne Auswahl über alle Serien hinweg. Bei mehreren Serien ist die zuerst aufgenommene zuerst dran. Fällige Wiederholungen gehen vor. Das Tageslimit für neue Karten gilt weiterhin. Ist es erreicht, bietet der Trainer an, heute noch 5, 10 oder 20 neue Wörter mehr zu lernen, ohne das Limit zu ändern. Gelernt wird wie in Anki:

- Vorderseite: das Wort und ein Satz aus den Untertiteln, in dem es vorkommt. Rückseite: Lesung, Grundform, Grammatik, Bedeutungen und bis zu zwei weitere Beispielsätze mit Fundstelle.
- Nach dem Aufdecken lässt sich jedes Wort im Satz anklicken, auch in den weiteren Beispielsätzen. Darunter erscheinen Grundform, Lesung, Grammatik und Bedeutungen in der eigenen Sprache (fehlen sie dort im Wörterbuch, die englischen). Mit DeepL steht auch da, was das Wort in diesem Satz heißt und welche Bedeutung aus dem Wörterbuch dazu passt. Eigennamen, die das Wörterbuch nicht kennt, und vom Admin entfernte Wörter bleiben außen vor.
- Unter „Grammar in this sentence“ stehen die Satzmuster des oberen Satzes, etwa 〜てしまう oder 〜なければならない, mit kurzer Bedeutung und zum Aufklappen mit Erklärung in der eigenen Sprache. Bisher nur für Japanisch. Die Regeln stehen in `backend/src/lib/japanese/patterns.ts`, die Texte in `pattern-texts.ts`. Mehrdeutiges bleibt absichtlich ohne Hinweis. Ein neues Muster braucht beides und einen Satz in `backend/test/patterns.test.ts`.
- „Fill the gap“ über der Karte macht daraus einen Lückentext: Man hört die Szene, das Wort fehlt im Satz und wird getippt (`backend/src/review/typed-answer.ts`).
  - Japanisch geht in Kanji, Kana oder Romaji, in allen üblichen Umschriften (shi/si, tsu/tu, ō/ou/oo). Lange Vokale und doppelte Konsonanten müssen stimmen, „tokyo“ reicht für とうきょう also nicht. Andere Schreibungen desselben Worts zählen (分かる für わかる), gleich klingende Wörter in falschen Kanji nicht.
  - Bei Sätzen ohne Ton, etwa aus Büchern, steht die Bedeutung als Hinweis dabei. Mit Ton zeigt sie „Show meaning“. Enter im leeren Feld spielt die Szene noch einmal.
  - Danach deckt sich die Karte auf und sagt, ob es stimmt oder nur die Form eine andere war. Bewertet wird weiterhin selbst, die passende Bewertung ist umrandet und liegt auf Leertaste und Enter.
  - Der Schalter gilt pro Gerät. Zusammen mit „Listening“ bleibt bis zur Antwort das Bild weg, der Satz mit Lücke steht trotzdem da.
- Bewertung mit Again / Hard / Good / Easy (Tasten 1 bis 4, Leertaste deckt auf und bewertet mit „Good“). Unter jedem Knopf steht, wann die Karte wiederkommt.
- Geplant wird mit [FSRS](https://github.com/open-spaced-repetition/ts-fsrs) (Modell FSRS-7, Ziel 90 % Behaltensquote, Lernschritte 1 und 10 Minuten). Steht sonst nichts an, warten Karten in den Lernschritten, bis sie wieder fällig sind, und erscheinen dann von selbst. Mit „Repeat … now“ lassen sich die der nächsten 20 Minuten vorziehen, jede einmal.
- Neue Karten sind pro Tag begrenzt (Standard 20, einstellbar unter „Account“). Der Lerntag beginnt wie in Anki um 4 Uhr morgens.
- Gelernt wird im eingestellten Lernmodus (Formen oder Grundformen), auf Wunsch nur für eine Episode.
- Jede Bewertung wird in `review_logs` gespeichert, damit sich die FSRS-Parameter später auf den eigenen Verlauf optimieren lassen.

## Auf dem Handy

Watchabulary lässt sich als App auf den Startbildschirm legen (PWA). Dafür braucht es eine HTTPS-Adresse und eine Verbindung zum Server, offline geht sie nicht.

- **Android (Chrome, Edge)**: „Account“ → „Install app“, oder im Browser-Menü „App installieren“.
- **iPhone und iPad**: in Safari „Teilen“ → „Zum Home-Bildschirm“.

Wer die Seite auf einem Handy oder Tablet im Browser öffnet, bekommt die Installation von selbst angeboten, nach „Not now“ erst nach 30 Tagen wieder. Chrome gibt den Knopf „Install app“ erst nach kurzer Nutzung frei, bis dahin steht dort der Weg über das Browser-Menü.

Auf Handys und in schmalen Fenstern (bis 720 px) gilt ein eigenes Layout: Navigation unten statt Kopfzeile, größere Schrift und Knöpfe, und beim Lernen füllt die Karte den Bildschirm. Lernmodus, Server-Einstellungen und Abmelden stehen dort unter „Account“. Die Regeln dazu stehen gesammelt am Ende von `frontend/src/style.css`. Handys erkennt `frontend/src/layout.ts` am Gerät, die Ansicht erscheint also auch quer gehalten und mit eingeschalteter „Desktopwebsite“. Tablets behalten die breite Ansicht.

Unter „Account“ → „Phone app and reminders“ lässt sich je Gerät eine tägliche Erinnerung einschalten. Sie kommt zur gewählten Uhrzeit (Ortszeit des Geräts), aber nur, wenn Karten anstehen. Auf dem iPhone geht das erst, wenn die App vom Startbildschirm geöffnet wurde (ab iOS 16.4). „Send a test“ schickt sofort eine Nachricht. Abmelden schaltet die Erinnerung auf dem Gerät aus.

Die Nachrichten laufen verschlüsselt über den Push-Dienst des Browsers. Der Server muss dafür `fcm.googleapis.com` (Chrome), `*.push.apple.com` (Safari), `*.push.services.mozilla.com` (Firefox) oder `*.notify.windows.com` (Edge) erreichen. Einzurichten ist nichts: Den nötigen Schlüssel erzeugt der Server selbst und legt ihn in der Datenbank ab (`server_settings`, `vapidKeys`).

## Backup und Anki

Unter „Account“ sichert jeder Nutzer seinen eigenen Lernstand als Datei (`.json.gz`): Wörter mit FSRS-Karten, alle Bewertungen, eigene Vokabellisten, Einstellungen samt Darstellung und welche Serien, Staffeln und Folgen er lernt. Untertitel, Bilder und das Konto gehören nicht dazu. Wer den ganzen Server sichern will, sichert `DATA_DIR` und gegebenenfalls Postgres.

- Beim Wiederherstellen gilt entweder je Wort der neuere Stand („Combine“), oder das Backup ersetzt alles („Replace“). Die Einstellungen kommen nur beim Ersetzen mit oder wenn das Konto noch nichts gelernt hat.
- Wörter und Serien stehen mit Namen in der Datei, nicht mit IDs. Ein Backup lässt sich deshalb auch auf einem anderen Server einspielen, mit SQLite wie mit Postgres. Fehlende Wörter werden angelegt, Beispielsätze gibt es, sobald die Folgen importiert sind. Fehlt eine gelernte Serie noch, meldet das die App.
- Vorhandene Wörter ändert ein Backup nie, denn sie gelten für alle Nutzer. Fehlende legt es bei Nutzern ohne Admin-Rechte nur an, wenn die eigene Textanalyse sie bestätigt, mit der Bedeutung aus dem Wörterbuch.
- Vokabellisten kommen mit eigenen Lesungen, Bedeutungen, Notizen und Fundstellen zurück. Bei „Combine“ bleibt eine vorhandene Liste, wie sie ist, und bekommt nur fehlende Wörter dazu.
- Hat ein Admin ein falsch erkanntes Wort seit dem Backup berichtigt und die Korrektur gemerkt, landet der Lernstand gleich beim richtigen Wort. Die Korrekturen selbst gelten für den ganzen Server und stehen nicht im Backup eines Nutzers, ebenso wenig wie gemeldete Wörter, API-Token und Geräte für Erinnerungen.
- Eine neue Spalte zum Lernstand gehört auch nach `backend/src/backup/`. Können ältere Versionen die Datei dann nicht mehr lesen, dort `BACKUP_VERSION` erhöhen.

„Export to Anki“ schreibt die Karten des Trainers (im eingestellten Lernmodus) als `.apkg`, das Anki, AnkiDroid und AnkiMobile direkt öffnen: Wort, Lesung als Furigana, Bedeutung, Grundform, Grammatik, JLPT-Stufe und ein Beispielsatz mit Fundstelle. Abstand und Fälligkeit sind enthalten, Anki übernimmt sie mit „Import any learning progress“. Ein späterer Export aktualisiert dieselben Notizen.

Mit verbundenem Jellyfin lassen sich Ton und Bild einzeln dazunehmen, beides ist zuerst aus:

- Der Ton ist die Untertitelzeile in der Tonspur der Lernsprache (MP3, mono), das Bild stammt aus ihrer Mitte (JPEG, höchstens 640 × 360). Beides steht auf der Rückseite der Karte.
- Beispielsätze mit Video gehen dann vor. Wörter ohne Video kommen ohne Ton und Bild mit. Wie überall zählen nur Titel, die für das Konto freigegeben sind.
- Jede Szene dauert etwa eine Sekunde, denn umwandeln muss sie Jellyfin. Der Export läuft deshalb im Hintergrund weiter, höchstens zwei Szenen gleichzeitig, und die fertige Datei liegt zwölf Stunden im temporären Ordner des Servers bereit. Ein Neustart bricht ihn ab.
- Ein späterer Export ohne Ton und Bild leert die beiden Felder in Anki wieder.
- Der Notiztyp hat dafür zwei Felder mehr als in älteren Exporten. Wer schon einen importiert hat, wählt in Anki beim nächsten Import einmal „Merge notetypes“ und bei „Update notes“ „Always“, sonst lässt Anki die vorhandenen Karten unverändert. Der Lernstand in Anki bleibt.

## Dashboard und Lernfortschritt

Die Startseite zeigt Serien, Filme und Bücher als Poster (wie in Jellyfin), jeweils mit Prozent und Fortschrittsbalken. Oben steht der Gesamtstand, daneben, wie viele Wörter man insgesamt schon kennt, und die JLPT-Übersicht. Ein Klick auf eine Serie öffnet die Serienseite mit Hintergrundbild, Staffelpostern und den Folgen als Vorschaubilder.

- Der Lernstand hängt am Wort, nicht an der Folge: Wer ein Wort lernt, hat es überall gelernt, wo es vorkommt. Eine neue Folge startet also nicht bei 0 %, wenn man ihre Wörter schon kennt.
- **Learned** (blau) = von Hand mit „Learned“ markiert (wird dann nicht abgefragt) oder im Trainer so fest, dass zwischen zwei Abfragen mindestens 90 Tage liegen (`LEARNED_AFTER_DAYS`). Eine falsche Antwort setzt das Wort zurück. **Currently learning** (gelb) = schon abgefragt, aber in den nächsten drei Monaten wieder dran. **In progress** (orange) = zum Lernen ausgewählt, noch nie abgefragt. Ignorierte Wörter zählen nicht mit.
- Bei einer Serie zählt jede Vokabel einmal, auch wenn sie in vielen Folgen vorkommt. Funktionswörter (Partikel, Hilfsverben) sind ausgenommen.
- Gezählt wird im eingestellten Lernmodus (Formen oder Grundformen).

### Balken nach Position

Die Balken von Folgen, Filmen, Kapiteln und ganzen Werken füllen sich nicht von links, sondern zeigen wie bei einem Torrent, wo die Wörter liegen (`backend/src/vocabulary/positions.ts`, `frontend/src/positions.ts`).

- Der Balken hat 100 Abschnitte. Von jeder Farbe gibt es so viel, wie der Prozentwert sagt, und zwar dort, wo die Wörter dieser Stufe am dichtesten liegen. Wo nichts Lernbares gesprochen wird, geht die Farbe davor weiter.
- Bei einer Serie oder einem Buch liegen alle Folgen bzw. Kapitel hintereinander.
- Die Stellen kommen nach der Seite in einer eigenen Anfrage je Werk, eine nach der anderen, auf der Startseite erst für sichtbare Poster. Geladen wird nur neu, wenn sich der Fortschritt geändert hat. Bis dahin und bei Fehlern gilt der gefüllte Balken.
- Abschalten lässt es sich unter „Account“ → „Appearance“ → „Progress bars“ (`users.progress_positions`). Dann entfällt auch die Berechnung.

### Auf eine Folge vorbereiten

Die Folgenseite zeigt vor dem Schauen, wie viel Prozent der gesprochenen Wörter man schon versteht, und die 20 Wörter, die in dieser Folge am meisten bringen (`backend/src/vocabulary/comprehension.ts`).

- Anders als beim Lernfortschritt zählt jede Wiederholung eines Worts. Als verstanden gilt ein Wort, das man von Hand mit „Learned“ markiert hat, oder sobald es im Trainer die Lernschritte hinter sich hat, nicht erst nach 90 Tagen. Auch beim Lernen nach Formen reicht eine Form: Wer 食べる kennt, versteht 食べました.
- Partikel, Namen aus JMnedict, ignorierte Wörter und Wörter ohne Bedeutung zählen nicht mit.
- Die 20 Wörter sind die häufigsten unverstandenen der Folge, bei Gleichstand zuerst die, die auch sonst oft vorkommen. „Know it“ markiert eines als bekannt, dann rückt das nächste nach.
- „Learn these words“ fragt nur diese Wörter ab, das wichtigste zuerst. Das Tageslimit gilt wie sonst auch, und in den übrigen Trainer kommen sie mit der ersten Antwort.

### Was als Nächstes?

„What’s next?“ auf der Startseite sortiert Serien, Filme und Bücher danach, wie viel man schon versteht, das Leichteste zuerst (`backend/src/vocabulary/up-next.ts`). „Episodes“ zeigt dieselbe Reihenfolge für einzelne Folgen und Kapitel.

- Gezählt wird wie auf der Folgenseite. Bei einer Serie zählen alle Folgen zusammen, darunter steht die leichteste.
- Die Werte aller Folgen kommen aus einer einzigen Abfrage und nur, wenn jemand die Seite öffnet oder dort den Lernmodus wechselt. Es wird nichts zusätzlich gespeichert.
- Titel ohne lernbare Wörter fehlen in der Liste.

### Statistik

„Statistics“ in der Kopfzeile zeigt die Serie an Lerntagen, die Wiederholungen pro Tag (30 oder 90 Tage) und was in den nächsten 14 Tagen fällig wird. Die laufende Serie steht auch auf der Startseite unter „Today“.

- Ein Lerntag zählt ab einer beantworteten Karte und beginnt um 4 Uhr morgens Ortszeit. Hat man heute noch nicht gelernt, bleibt die Serie bis zum Ende des Tages bestehen.
- Serie und Wiederholungen zählen beide Lernmodi zusammen, auch rückwirkend, denn jede Bewertung steht in `review_logs`. Die Vorschau gilt für den eingestellten Lernmodus.
- In der Vorschau zählt Überfälliges zu heute. Neue Wörter sind nicht dabei, und jede Karte steht nur mit ihrem nächsten Termin drin.

Admins sehen unter „Server settings“ → „Statistics“ dieselben Wiederholungen über alle Nutzer zusammen, dazu wie viele davon gerade lernen, wie viele Wörter und Titel es gibt und wie viel der JLPT-Listen in den Medien vorkommt (`backend/src/stats/server-stats.ts`). Ein Wort zählt dort als gelernt, sobald es irgendein Nutzer gelernt hat, egal in welchem Lernmodus.

### JLPT

Jede Vokabel bekommt, wenn bekannt, ihre JLPT-Stufe (N5 bis N1) als Abzeichen: in der Vokabelliste, im Seitenpanel und auf der Lernkarte. Die Übersicht zeigt pro Stufe, wie viele Wörter der Liste gelernt sind, wie viele in Arbeit und wie viele in den eigenen Medien vorkommen. Ein Klick auf N5 bis N1 öffnet die Wortliste der Stufe mit allen Wörtern, die in den eigenen Medien vorkommen. „▶ Scene“ spielt dort bei jedem Klick eine andere Stelle mit dem Wort ab, sofern Jellyfin verbunden ist.

„Learn“ neben einer Stufe startet einen eigenen Lernmodus: Er fragt nur Wörter dieser Stufe ab, die in irgendeiner importierten Serie vorkommen, auch wenn man sie nicht mit „+ Study“ lernt. Der Beispielsatz kommt, wenn möglich, aus einer Folge mit Video. Szenen zeigt dieser Modus aus allen Titeln, die für das Konto freigegeben sind, auch aus solchen ohne „+ Study“; gelernte Titel gehen vor. „Learn all“ nimmt alle Stufen, N5 zuerst. Beim Lernen nach Formen kommt je Wort nur eine Form dran. Das Tageslimit gilt gemeinsam mit dem übrigen Trainer. Beantwortete Wörter gehören danach zum Trainer und werden auch dort wiederholt, die übrigen nicht.

Die Listen stammen von Jonathan Waller (tanos.co.uk) in der Aufbereitung von [stephenmk/yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab) mit JMdict-IDs, Lizenz CC BY-SA 4.0 (siehe `backend/resources/README.md`). Zugeordnet wird über die JMdict-ID, sonst über Schreibung und Lesung. Die offiziellen JLPT-Listen gibt es seit 2010 nicht mehr, die Stufen sind also eine gute Näherung.

### Kanji

Auf der Rückseite der Lernkarte, beim Nachschlagen eines Worts im Satz und in der Seitenleiste jeder Wortliste stehen die Kanji des Worts als Knöpfe. Ein Klick öffnet das Kanji über der Seite, die Lernkarte bleibt offen. Das gibt es nur beim Japanischlernen.

- Zu sehen sind Bedeutungen, On- und Kun-Lesungen, Strichzahl, Schulstufe und die Strichfolge: einmal geschrieben und darunter Strich für Strich.
- Darunter stehen alle eigenen Wörter mit diesem Kanji, aus den sichtbaren Medien, den eigenen Listen und dem Trainer, schon gelernte zuerst. Von dort geht es zu den übrigen Kanji eines Worts weiter.
- Bedeutungen und Lesungen kommen aus [KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project) (EDRDG, CC BY-SA 4.0). Es hat keine deutschen Bedeutungen, sie erscheinen deshalb auf Englisch. „As a word“ zeigt, was das Kanji allein als Wort heißt, laut JMdict und wenn möglich auf Deutsch.
- KANJIDIC2 lädt der Server zusammen mit JMdict, auch beim Aktualisieren unter „Server settings“ → „Dictionary“. Ist das Wörterbuch schon da, holt er es beim nächsten Start nach. Ohne Internet: `kanjidic2-all-*.json` nach `data/jmdict/` legen.
- Die Strichfolge stammt von [KanjiVG](https://kanjivg.tagaini.net) (Ulrich Apel, CC BY-SA 3.0) und liegt der App bei (`backend/resources/README.md`).

### Eigene Vokabellisten

Unter „Lists“ legt jeder Nutzer eigene Listen an, zum Beispiel für einen Anime. Wörter kommen hinein, indem man sie eintippt oder in einer Folge bzw. JLPT-Stufe „+ Add to list“ drückt. „+ Add all to list“ nimmt alle gerade angezeigten Wörter auf. Getippte Formen werden zur Grundform (食べました → 食べる), Ausdrücke aus mehreren Wörtern bleiben ganz (影分身の術). Zu solchen Ausdrücken findet die App keine Beispielsätze, denn Untertitel sind in einzelne Wörter zerlegt.

Lesung, Bedeutungen und Notiz lassen sich je Liste ändern. Das gilt nur dort, das gemeinsame Wörterbuch bleibt, wie es ist. Mit eigener Bedeutung sind auch Wörter lernbar, die in keinem Wörterbuch stehen. „Learn this list“ fragt nur die Wörter der Liste ab, neue in deren Reihenfolge und auch solche, die in keiner importierten Folge vorkommen. Notizen erscheinen auf der Rückseite der Karte. Wird eine Liste gelöscht, bleibt der Lernstand.

„Export“ lädt die Liste als `.watchabulary.json` herunter, „Import list“ legt aus so einer Datei eine neue Liste an. Darin stehen Wörter, Lesungen, Bedeutungen, Notizen und die Folge, aus der ein Wort stammt, aber keine Untertitelsätze, keine Videos und kein Lernstand. Sätze und Szenen holt sich die App beim Empfänger aus dessen eigenen Folgen. Von Hand geschrieben genügt:

```json
{ "format": "watchabulary-list", "version": 1, "name": "Naruto", "words": [{ "word": "影分身の術", "meanings": ["Shadow Clone Technique"] }] }
```

Eine Liste fasst höchstens 5000 Wörter. Im Backup des Lernstands unter „Account“ sind alle eigenen Listen enthalten. Wörter, deren Bedeutung nur in einer Liste steht, fehlen im Anki-Export.

### Bilder (Jellyfin oder TMDB)

- Aus Jellyfin importierte Folgen und Filme nehmen die Bilder direkt aus Jellyfin: Serienposter, Hintergrund, Staffelposter und Folgenbild. Sie laufen über den Watchabulary-Server, der Jellyfin-Schlüssel bleibt dort.
- Für hochgeladene Untertitel holt der Server die Bilder von [TMDB](https://www.themoviedb.org/), wenn `TMDB_API_KEY` gesetzt ist: nach Titel gesucht, inklusive Staffelposter und Folgenbilder. Hat die Suche das falsche Ergebnis gefunden, lässt sich auf der Serienseite die TMDB-ID angeben („Load images from TMDB“).
- Ohne Bild gibt es einen farbigen Platzhalter mit dem Titel.

## Darstellung

Unter „Account“ → „Appearance“ wählt jeder Nutzer hell, dunkel, wie das Gerät (Standard) oder eigene Farben: ein fertiger Style wie „Sakura“ oder selbst Hintergrund und Akzent. Karten, Linien und Schrift leitet `frontend/src/theme.ts` daraus ab und achtet auf lesbaren Kontrast. Die Farben der Lernstufen (blau, gelb, orange) bleiben in jedem Style gleich.

Alle Farben stehen als CSS-Variablen oben in `frontend/src/style.css`, einmal für hell und einmal für dunkel. Neue Ansichten nehmen nur diese Variablen, z. B. `--surface` für Flächen, `--accent-text` für farbige Schrift und `--on-accent` für Schrift auf der Akzentfarbe.

## Tokenizer

Die Zerlegung in Wörter übernimmt [Lindera](https://github.com/lindera/lindera) mit dem eingebetteten UniDic-Wörterbuch (`lindera-wasm-unidic-nodejs`).
UniDic liefert pro Wort Grundform, Lesung und Konjugationsform, erkennt viele Eigennamen und läuft ohne externe Dienste.
Lesungen werden in dieser Reihenfolge gesetzt: UniDic (passend zum Kontext), JMdict, Furigana aus dem Untertitel. Der Schalter „Furigana“ im Trainer zeigt Lesungen über allen Kanji, auch im Satz und schon vor der Antwort. Ohne ihn erscheint nur die Lesung des Wortes, und erst mit der Antwort.

Englisch zerlegt [winkNLP](https://winkjs.org/wink-nlp/) mit dem Modell `wink-eng-lite-web-model`, ebenfalls ohne externe Dienste. Kurzformen wie „don't“ und „we're“ werden aufgelöst, Hilfsverben, Artikel und Pronomen zählen wie japanische Partikel nicht als Vokabeln.

## Einrichtung

Voraussetzung: Node.js 24 oder neuer (ts-fsrs 6 verlangt das).

```bash
npm install
npm run db:migrate -w backend
```

### Wörterbücher (JMdict und WikDict)

Bedeutungen und Lesungen kommen aus JMdict, JMnedict (Namen) und KANJIDIC2 (Kanji), aufbereitet von [jmdict-simplified](https://github.com/scriptin/jmdict-simplified). Der Server lädt sie von selbst (rund 40 MB von GitHub), sobald jemand Japanisch als Lernsprache wählt. Klappt das nicht, etwa ohne Internet, holt ein Admin es unter „Server settings“ → „Dictionary“ nach. Danach bekommen auch schon importierte Wörter ihre Bedeutung.

Für Englisch kommen die deutschen Bedeutungen aus [WikDict](https://www.wikdict.com/) (aus Wiktionary, CC BY-SA 4.0). Die Datei (rund 23 MB von `download.wikdict.com`) lädt der Server, sobald jemand Englisch wählt. Von Hand gehört sie als `en-de.sqlite3` nach `data/wikdict/`.

Beim Lernen einzelner japanischer Formen wird die Bedeutung passend gebeugt: してくれません heißt „won't do (for me)“, nicht „to do“. Das geschieht nach festen Regeln aus der Grammatik der Form (`backend/src/vocabulary/form-meaning.ts`), ohne Übersetzungsdienst.

Mit einem API-Key von [DeepL](https://www.deepl.com/en/pro#api) (kostenlos mit begrenzter Zeichenzahl, „Server settings“ → „Connections“ → „Translation“) zeigt die Lernkarte zusätzlich den Beispielsatz übersetzt und was das Wort in genau diesem Satz heißt. DeepL übersetzt dafür den ganzen Satz mit markiertem Wort, so stammen beide aus derselben Übersetzung. Passende Bedeutungen aus dem Wörterbuch sind mit „fits here“ markiert. Passt keine, steht ein Hinweis da, wobei der Vergleich Synonyme nicht erkennt und eine Bedeutung in der eigenen Sprache braucht. Heißt das Wort in mehreren Sätzen Verschiedenes, fasst die Karte die schon übersetzten Sätze je Bedeutung zusammen und zeigt für die zwei häufigsten je einen Satz statt der weiteren Beispielsätze. Die Nachbarzeilen gehen als Kontext mit. Übersetzt wird erst, wenn eine Karte erscheint oder man ein Wort im Satz anklickt, und alles nur einmal (Tabelle `line_translations`). Neben dem Schlüssel steht der aktuelle Verbrauch mit dem Limit des eigenen Tarifs, bei bezahlten Tarifen auch das Limit des Schlüssels und das Ende des Abrechnungszeitraums, soweit DeepL beides meldet.

Wörter ohne Bedeutung sind nicht lernbar und zählen nicht zum Fortschritt. Mit DeepL schlägt „Translate“ unter „Server settings“ → „Words“ Bedeutungen aus bis zu drei verschiedenen Sätzen vor, gleiche zusammengefasst, und zeigt diese Sätze übersetzt. Auch diese Übersetzungen werden gespeichert und kosten nur einmal.

Kennt das Wörterbuch ein neu importiertes Wort nicht, übersetzt der Server es im Hintergrund selbst, einmal für sich und einmal im Satz. Meinen beide dasselbe, wird die Bedeutung gespeichert, sonst landet das Wort unter „Needs attention“. „Process all words again“ auf derselben Seite sucht alle Wörter der Sprache noch einmal im Wörterbuch und lässt den Rest genauso prüfen. Vorher steht dort, wie viele Zeichen das bei DeepL höchstens kostet. Lernstand und von Hand Geändertes bleiben, und Übersetztes wird nicht zweimal bezahlt. An DeepL gehen je Anfrage 50 Wörter und 50 Sätze, ohne Nachbarzeilen. Was noch offen ist, merkt sich der Server: Ist DeepL überlastet oder das Kontingent aufgebraucht, macht er später von selbst weiter, auch nach einem Neustart. „▶ Scene“ spielt eine Stelle ab, an der das Wort vorkommt, jedes Mal eine andere (nur mit verknüpftem Jellyfin-Video).

Von Hand geht es auch:
Die Datei `jmdict-all-*.json` (enthält auch deutsche Bedeutungen) nach `data/jmdict/` legen.
Beim nächsten Start wird daraus ein Index unter `data/jmdict/db` gebaut.

Optional, aber für Anime sehr nützlich: `jmnedict-all-*.json` (Namenswörterbuch) aus demselben Release ebenfalls nach `data/jmdict/` legen.
Dann bekommen auch Figuren- und Ortsnamen Lesung und Erklärung (z. B. 目暮 → めぐれ, „Megure (surname)“).
JMnedict wird nur gefragt, wenn JMdict ein Nomen nicht kennt.

Die neueste passende Datei im Ordner wird automatisch gefunden, ein Update braucht keine Konfiguration.

Pfade und Datenbank lassen sich über Umgebungsvariablen anpassen:

| Variable | Standard |
| --- | --- |
| `DATA_DIR` | `data/` |
| `DATABASE_PATH` | `$DATA_DIR/watchabulary.db` |
| `DATABASE_URL` | leer. Mit `postgres://…` läuft alles über Postgres statt SQLite |
| `JMDICT_JSON_PATH` | neueste `$DATA_DIR/jmdict/jmdict-all-*.json` |
| `JMDICT_DB_PATH` | `$DATA_DIR/jmdict/db` |
| `JMNEDICT_JSON_PATH` | neueste `$DATA_DIR/jmdict/jmnedict-*.json` |
| `JMNEDICT_DB_PATH` | `$DATA_DIR/jmdict/jmnedict-db` |
| `WIKDICT_PATH` | `$DATA_DIR/wikdict/en-de.sqlite3` |
| `MEANING_LANGUAGES` | `eng,ger` |

### Falsch erkannte Wörter

Die Textanalyse trennt manchmal falsch: Aus あちっ wird あ und das Verb ちう. Unter „Server settings“ → „Words“ → „Edit“ berichtigt ein Admin das in jedem Wort, nicht nur unter „Needs attention“:

- „+“ und „−“ nehmen Buchstaben davor oder danach dazu oder weg (im Englischen ganze Wörter). Das Wort lässt sich auch frei eintippen. Lesung, Wortart und Bedeutung kommen, wenn möglich, aus dem Wörterbuch.
- Darunter stehen alle Stellen, an denen das Wort vorkommt. Vorausgewählt sind die mit denselben Buchstaben. Was abgewählt wird, bleibt beim bisherigen Wort. So lässt sich auch ein Eintrag aufteilen, hinter dem zwei Wörter stecken.
- Gibt es das richtige Wort schon, kommen die Stellen dort dazu. Der Lernstand geht mit über, sobald das falsche Wort nirgends mehr vorkommt. Wer beide gelernt hat, behält den neueren Stand und alle Bewertungen.
- „Also correct this in later imports“ merkt sich die Korrektur (`word_corrections`) für neue Folgen und ausgetauschte Untertitel.

Auf der Rückseite einer Lernkarte kann jeder Nutzer mit „Report“ ein Wort melden und wählen, was nicht stimmt (Wort, Übersetzung, Lesung oder etwas anderes), auf Wunsch mit Notiz. Es steht dann ganz oben unter „Needs attention“, bis ein Admin es ändert, entfernt oder die Meldung mit „Dismiss report“ schließt.

### SQLite oder Postgres

Ohne weitere Angaben liegt alles in einer SQLite-Datei. Mit `DATABASE_URL=postgres://nutzer:passwort@host:5432/watchabulary` nimmt Watchabulary Postgres, die Tabellen legt es beim Start selbst an. Das Passwort kann auch in `PGPASSWORD` stehen, dann stören Sonderzeichen nicht. Wörterbuch und Anmeldegeheimnis bleiben in `DATA_DIR`.

Vorhandene Daten ziehen so um (App vorher beenden, die Postgres-Datenbank muss leer sein, die SQLite-Datei bleibt stehen):

```bash
DATABASE_URL=postgres://… npm run db:copy-to-postgres
```

Im Code gibt es nur ein Schema (`backend/src/db/schema.ts`) und eine Fassung jeder Abfrage. Eigenes SQL muss in beiden Datenbanken laufen: Wahrheitswerte ohne `= 1` abfragen, mit `count(*) FILTER (WHERE …)` zählen, Namen mit Großbuchstaben in Anführungszeichen setzen. Eine Schemaänderung braucht zwei Migrationen: `npm run db:generate -w backend` für SQLite, von Hand in `backend/drizzle-postgres` samt Eintrag in `meta/_journal.json` für Postgres. `test/database.test.ts` prüft, ob beide zum Schema passen.

## Untertitel importieren

Unterstützt werden SRT, WebVTT und ASS/SSA (das übliche Format in Anime-MKVs). Das Format wird am Inhalt erkannt.
Bei Japanisch werden Zeilen ohne japanische Schrift (z. B. Romaji oder Übersetzungen) übersprungen, bei Englisch Zeilen in anderer Schrift.

```bash
npm run import -w backend -- /pfad/zur/datei.ass --title "Detektiv Conan" --season 1 --episode 1
```

Eingebettete Spuren aus einer MKV lassen sich z. B. mit ffmpeg herausziehen (`ffmpeg -i folge.mkv -map 0:s:0 folge.ass`).
Später holt Watchabulary sie direkt über die Jellyfin-API.

Optionen: `--language ja|en` (Standard `ja`), `--type anime|series|movie`, `--unit-title "..."`, `--replace` (Episode neu importieren), `--no-dictionary` (ohne Wörterbuch).
Der Import läuft in einer Transaktion: Bricht er ab, bleibt die Datenbank unverändert.

## Bücher importieren

Bücher sind eine eigene Medienart neben Serien und Filmen. Admins importieren sie unter „Server settings“ → „Import“ als Datei oder aus BookOrbit. Titel, Autor, Titelbild und Kapitel kommen aus der Datei.

- Ein Buch lernt man ganz oder kapitelweise, mit „+ Study“ wie bei Serien. Auf der Lernkarte steht an der Stelle des Videos der Satz aus dem Buch, darunter Buch, Kapitel und Satznummer.
- Unterstützt werden EPUB, KEPUB, MOBI, AZW und AZW3 bis 100 MB. Das Format wird am Inhalt erkannt. Dateien mit Kopierschutz (DRM) lehnt der Import ab.
- Am besten eignen sich EPUB und AZW3. Alte MOBI-Dateien (MOBI 6) kennen keine Furigana, dort steht die Lesung mitten im Satz (図書館としょかん) und stört die Worterkennung.
- Kapitel kommen aus dem Inhaltsverzeichnis, sonst aus den Überschriften. Sehr kurze Abschnitte wie ein Titelblatt gehören zum nächsten Kapitel. Sätze ohne japanische Schrift fallen weg.
- Wird ein Buch noch einmal importiert, fragt die App, ob sie es ersetzen soll. Gelernte Wörter bleiben, ebenso die Auswahl einzelner Kapitel (nach Nummer).
- Gelöscht werden Bücher unter „Server settings“ → „Subtitles & books“.

In der Datenbank ist ein Buch ein Werk (`media.type` = `book`), ein Kapitel eine Folge (`media_units.type` = `chapter`) und ein Satz eine Untertitelzeile. Zeiten gibt es nicht, in `start_time` und `end_time` steht die Nummer des Satzes.

### BookOrbit

Mit [BookOrbit](https://github.com/bookorbit/bookorbit) lassen sich Bücher direkt aus der eigenen Sammlung übernehmen:

1. In BookOrbit in den eigenen Einstellungen unter „API keys“ einen Schlüssel anlegen. Als Zugriff reicht „Read only“, aber unter „Extra permissions“ muss „Download books“ angehakt sein, auch bei Admins. Das BookOrbit-Konto braucht dafür selbst die Rechte „Create API keys“ und „Download books“.
2. In Watchabulary unter „Server settings“ → „Connections“ → „Media“ Adresse und Schlüssel eintragen. Der Watchabulary-Server muss BookOrbit selbst erreichen, auch aus dem Container heraus.
3. Unter „Server settings“ → „Import“ erscheint „Import from BookOrbit“ mit Suche. Hat ein Buch mehrere Dateien, nimmt Watchabulary zuerst EPUB, dann AZW3, dann MOBI.

Schlüssel laufen in BookOrbit ab (Standard: nach 90 Tagen). Danach dort einen neuen anlegen und in Watchabulary eintragen.

## App starten

### Mit Docker

```bash
docker compose up -d --build     # App unter http://localhost:3000
docker compose logs -f           # Meldungen des Servers
```

Datenbank, Wörterbuch und Anmeldegeheimnis liegen im Volume `data` und überstehen ein Update. Einstellungen kommen aus `.env` (Vorlage: `.env.example`), dort gehen alle Umgebungsvariablen aus dieser Anleitung.

Mit Postgres in einem zweiten Container: in `.env` ein `POSTGRES_PASSWORD` setzen, dann

```bash
docker compose -f compose.yaml -f compose.postgres.yaml up -d --build
```

Statt der Docker-Volumes gehen eigene Ordner, immer mit vollem Pfad und je einem für sich:

```bash
DATA_PATH=/mnt/docker/watchabulary/data          # Wörterbuch, Anmeldegeheimnis und SQLite-Datenbank
POSTGRES_PATH=/mnt/docker/watchabulary/postgres  # Datenbank von Postgres
```

Fehlende Ordner legt Docker an, die Rechte setzt der Container beim Start. Vorhandene Daten ziehen beim Umstellen nicht mit um.

Für einen schon vorhandenen Postgres-Server reicht `compose.yaml` mit `DATABASE_URL` in `.env`.

Ohne `--build` nimmt Docker das fertige Image `ghcr.io/tsamsiyu1/watchabulary` (für x86-64), das GitHub bei jedem Push auf `main` baut (`.github/workflows/image.yml`). Aktualisieren: `docker compose pull`, dann `docker compose up -d`. Welche Version läuft, steht unter „Server settings“ links unten, im fertigen Image samt Commit. Die Nummer kommt aus der `package.json`.

In Portainer: neuer Stack aus dem Git-Repository, Compose-Pfad `compose.yaml`, zusätzlicher Pfad `compose.postgres.yaml`, `POSTGRES_PASSWORD` als Umgebungsvariable. Dort wirken auch `DATA_PATH`, `POSTGRES_PATH`, `WATCHABULARY_PORT`, `DATABASE_URL`, `BASE_URL`, `SECURE_COOKIES`, `TRUSTED_ORIGINS` und `PASSWORD_LOGIN`, alles andere stellt der Admin in der App ein.

Daten aus dem Ordner `data` der Entwicklungsumgebung mitnehmen (App vorher beenden, vor dem ersten Start des Containers):

```bash
docker compose build
docker compose run --rm --entrypoint sh -v ./data:/import:ro watchabulary -c 'cp -r /import/. /data'
```

Danach von SQLite nach Postgres umziehen:

```bash
docker compose -f compose.yaml -f compose.postgres.yaml run --rm watchabulary npm run db:copy-to-postgres
```

### Ohne Docker

Entwicklung (das Frontend leitet `/api` an das Backend weiter):

```bash
npm run dev            # beides zusammen, App unter http://localhost:5173

# oder einzeln in zwei Terminals
npm run dev:backend    # http://localhost:3000
npm run dev:frontend   # http://localhost:5173
```

Produktiv: Frontend bauen, dann liefert das Backend alles unter einem Port aus.

```bash
npm run build
npm start              # http://localhost:3000 (PORT, HOST anpassbar)
```

### Konten und Jellyfin

Beim ersten Start führt die App auf eine Einrichtungsseite, auf der das Admin-Konto angelegt wird. Danach lädt der Server im Hintergrund das Wörterbuch. Das geht auch mit `ALLOW_REGISTRATION=false`. In bestehenden Installationen wird das älteste Konto Administrator.

Nur Admins können Untertitel und Bücher importieren und die gemeinsame Bibliothek ändern (Folgen löschen, Bilder neu laden, Videos verknüpfen). Unter „Server settings“ → „Words“ berichtigen sie Wörter samt Lesung und Bedeutung, sehen die Wörter ohne Bedeutung und entfernen Unbrauchbares (umkehrbar, gilt auch für spätere Importe). Unter „Server settings“ (Zahnrad oben rechts, `/settings`) verwalten sie Benutzer (anlegen, Passwort zurücksetzen, Admin-Rechte, löschen) und stellen Registrierung, Jellyfin, BookOrbit, Jimaku, OpenSubtitles, TMDB und DeepL ein. Änderungen wirken sofort. Ist eine Umgebungsvariable gesetzt (`ALLOW_REGISTRATION`, `JELLYFIN_URL`, `JELLYFIN_API_KEY`, `TMDB_API_KEY`, `TMDB_LANGUAGE`, `JIMAKU_API_KEY`, `OPENSUBTITLES_…`, `DEEPL_API_KEY`, `BOOKORBIT_URL`, `BOOKORBIT_API_KEY`, `OIDC_…`, `BASE_URL`), hat sie Vorrang und die Einstellung ist in der App gesperrt.

Jeder Nutzer braucht ein Konto. Die Anmeldung läuft über [Better Auth](https://www.better-auth.com) (`backend/src/auth`). Standard ist ein eigenes Konto mit Benutzername und Passwort (Sitzung per HttpOnly-Cookie, 30 Tage gültig, Anmeldeversuche begrenzt).
Untertitel und Wörter sind für alle gemeinsam, Lernstand und Lernmodus gehören jedem Nutzer selbst.

#### Zugriff je Benutzer

Unter „Server settings“ → „Users“ → „Accounts“ hat jedes Konto eine Zeile. Hinter „Edit“ steht die letzte Anmeldung, womit es sich anmeldet (Passwort, OIDC, Jellyfin) und was es sehen darf. Der Zugriff lässt sich je Konto einschränken, alles zusammen gilt gleichzeitig:

- **Bibliotheken**: alle oder nur bestimmte (Anime, Serien, Filme, Bücher). Gemeint sind die Medienarten in Watchabulary, nicht die Bibliotheken in Jellyfin.
- **Altersfreigabe**: nur Titel bis zu einem Alter. Titel ohne Freigabe sind dann verborgen, außer man erlaubt sie ausdrücklich.
- **Einzelne Titel**: „Always“ oder „Never“ geht vor Bibliothek und Altersfreigabe. Wer nur bestimmte Serien erlauben will, schaltet alle Bibliotheken ab und setzt diese auf „Always“.

Admins sehen immer alles. Die Rechte prüft der Server: Ein verborgener Titel fehlt auch in Beispielsätzen, Szenen, Bildern, Zahlen und neuen Karten (`backend/src/users/access.ts`; neue Abfragen auf Medien brauchen `isVisible`). Schon begonnene Karten bleiben im Trainer, nur ohne Sätze aus dem Titel. Wird er wieder erlaubt, kommen auch seine neuen Wörter zurück.

Womit neue Konten beginnen, steht unter „Users“ → „New users“, egal ob sie durch Registrierung, OIDC, Jellyfin oder einen Admin entstehen. Bestehende Konten ändert das nicht.

Altersfreigaben kommen beim Import aus Jellyfin, sonst von TMDB (zuerst die des Landes aus `TMDB_LANGUAGE`, dann Deutschland und USA). Unter „Age ratings“ lädt ein Admin sie für schon importierte Titel und ändert sie von Hand. Für Bücher gibt es keine Quelle.

Optional lässt sich ein Jellyfin-Server anbinden (`JELLYFIN_URL`). Unter „Server settings“ → „Connections“ → „Media“ trägt ein Admin dafür die Adresse und einen API-Schlüssel ein. Den Schlüssel erzeugt man im Jellyfin-Dashboard unter „API Keys“. Darüber laufen Importe, Bilder und Szenen für alle Nutzer. Er gilt, bis man ihn in Jellyfin löscht, auch für mehrere Installationen gleichzeitig, und sieht alle Bibliotheken. Eine Anmeldung mit einem Jellyfin-Konto aus einer früheren Version gilt weiter, bis ein Schlüssel eingetragen ist. Nutzer ohne Admin-Rechte können nur die kurzen Szenen zu den Untertitelzeilen abspielen: Der Server gibt nur die Videostücke heraus, in denen die Szene liegt (wenige Sekunden mehr als der Satz). Ganze Folgen sehen zunächst nur Admins. Mit „Everyone may watch whole episodes and movies“ (unter „Media“ → „Videos“) dürfen es alle, aber nur bei Titeln, die für ihr Konto freigegeben sind. Auf andere Videos in Jellyfin haben Nutzer keinen Zugriff.

Jellyfin muss nur für den Watchabulary-Server erreichbar sein, nicht für den Browser. Wer ein Jellyfin-Konto hat, kann sich damit auch bei Watchabulary anmelden (beim ersten Mal wird ein Konto angelegt).

Ohne `JELLYFIN_URL` gibt es nur eigene Konten. Wer bisher ohne Konto gearbeitet hat: Das erste registrierte Konto übernimmt den bisherigen Lernstand.

#### Anmeldung über einen eigenen OIDC-Anbieter (Authentik, Keycloak, Authelia …)

Einzurichten unter „Server settings“ → „Connections“ → „Sign-in“, zusätzlich zur Anmeldung mit Passwort. In Authentik:

1. Eine Anwendung mit einem OAuth2/OpenID-Provider anlegen, Client-Typ „Confidential“.
2. Als Redirect-URI (Strict) die Adresse eintragen, die Watchabulary auf der Seite anzeigt, z. B. `https://watchabulary.example.org/api/auth/callback/oidc`.
3. Einen Signing Key auswählen. Ohne ihn lehnt Watchabulary den Anbieter ab.
4. Client-ID, Client-Secret und die „OpenID Configuration URL“ (oder den Issuer) in Watchabulary eintragen.

Der Watchabulary-Server muss den Anbieter selbst erreichen, auch aus dem Container heraus. Die Anmeldung geht nur über die eingetragene Watchabulary-Adresse. Client-ID und -Secret gehen im Formular an den Token-Endpunkt (`client_secret_post`), das muss z. B. Authelia ausdrücklich erlauben.

Bei der ersten Anmeldung entsteht ein Konto, auch bei geschlossener Registrierung (abschaltbar). Gibt es schon ein Konto mit demselben Benutzernamen (`preferred_username`), wird es verknüpft und behält Lernstand und Admin-Rechte. Deshalb sollten Nutzer ihren Benutzernamen beim Anbieter nicht selbst ändern können. Die E-Mail spielt keine Rolle. Bei abweichendem Namen verknüpft man das Konto unter „Account“. Nach der ersten Anmeldung zählt die Kennung des Anbieters, nicht mehr der Name.

`PASSWORD_LOGIN=false` schaltet die Anmeldung mit Passwort und mit Jellyfin sowie die Registrierung ab. Das gilt erst, wenn ein OIDC-Anbieter eingerichtet ist. Fällt der Anbieter aus, die Variable entfernen und neu starten.

#### Folgen aus Jellyfin und Szenen zu jeder Vokabel

Importiert wird unter „Server settings“ → „Import“ (nur Admins). Ist ein Jellyfin-Schlüssel eingetragen, gibt es dort „Import from Jellyfin“: Serie oder Film suchen, dann einzelne Folgen oder alle neuen Folgen einer Serie importieren. Die japanische Untertitelspur holt Jellyfin direkt aus der MKV (oder aus einer externen Datei). Bild-Untertitel (PGS, VobSub) gehen nicht, dafür braucht es Text-Untertitel (ASS, SRT).

Separate Untertiteldateien (z. B. `Folge.ja.srt` neben dem Video) funktionieren genauso, sobald Jellyfin sie der Folge zuordnet. Spuren ohne Sprachangabe werden importiert, wenn sie Japanisch enthalten.

Hat eine Folge oder ein Film keine japanischen Text-Untertitel, erscheint nach dem Importversuch „Search subtitles“. Dort wählt man die Quelle, gesucht wird nur in dieser:

- **Jellyfin**: alle Spuren, die Jellyfin zur Folge kennt, und die Suche über Jellyfins Untertitel-Plugins. 
- **OpenSubtitles**: OpenSubtitles.com, mit kostenlosem API-Key. Ein Konto ist optional und erhöht das Download-Limit pro Tag.
- **Jimaku**: [jimaku.cc](https://jimaku.cc), japanische Untertitel vor allem für Anime, mit kostenlosem API-Key.

Die Schlüssel stehen unter „Server settings“ → „Connections“ → „Subtitles“.

Kommt in Jellyfin eine neue Folge zu einer Serie dazu, die schon in Watchabulary ist, importiert der Server sie von selbst (`backend/src/import/auto-import.ts`). Unter „Import“ → „New episodes“ stellt ein Admin das ein: nur mit Untertiteln, die Jellyfin zur Folge hat (Standard), auch mit welchen aus dem Netz, oder aus.

- Darunter hat jede Serie einen Haken. „All series, also ones added later“ nimmt alle, auch künftige. Ohne ihn gilt der Import nur für die einzeln angehakten.
- Gesucht wird alle 15 Minuten, mit „Check now“ sofort. Beim ersten Mal merkt sich der Server nur, welche Folgen einer Serie es schon gibt. Ältere importiert man weiter von Hand. Dasselbe gilt für alles, was dazukommt, während der Import aus oder die Serie nicht angehakt ist.
- Fehlen Untertitel, steht die Folge unter „Waiting for subtitles“. Der nächste Versuch kommt nach einer Stunde, dann immer seltener, höchstens einmal am Tag, und nach 30 Tagen keiner mehr.
- Im Netz zählen nur Treffer über die IDs der Serie (TMDB, IMDb, AniList), nichts maschinell Übersetztes, und höchstens zwei Downloads je Versuch. Jimaku nennt die Staffel nicht und wird deshalb nur für die erste gefragt.
- Gelöschte Folgen kommen nicht zurück. Serien aus hochgeladenen Untertiteln sind erst dabei, wenn eine Folge davon aus Jellyfin importiert wurde.
- Ist höchstens ein Zehntel des DeepL-Kontingents übrig, kommt die Folge trotzdem, aber ihre Wörter ohne Wörterbucheintrag warten, bis wieder mehr da ist.

Unter „Server settings“ → „Subtitles“ lassen sich importierte Untertitel austauschen (über dieselbe Suche oder eine Datei) oder löschen. Der Lernstand hängt an den Wörtern und bleibt dabei erhalten. Der gewählte Untertitel wird nur in Watchabulary importiert, in der Jellyfin-Mediathek ändert sich nichts.

Importierte Folgen sind mit dem Video verknüpft. Dann gibt es

- in der Vokabelliste bei jedem Vorkommen ▶: spielt die Szene ab (hält nach dem Satz an, „Keep watching“ läuft bei Admins weiter),
- im Trainer die Szene zum Beispielsatz direkt auf der Karte (Taste S spielt sie noch einmal, Taste O oder „Other scene“ wechselt samt Satz zu einer anderen Szene mit demselben Wort, falls es eine gibt). Vier Schalter bestimmen, wie: „Autoplay“ startet sie von selbst, „Video“ zeigt das Bild, „Audio only“ spielt nur den Ton, „Listening“ ist der Hörmodus: Zuerst läuft nur der Ton, Wort und Satz erscheinen erst mit der Antwort. Als Hilfe zeigt Taste H den Satz mit einer Lücke. Videos kommen nur aus Folgen und Filmen, die man mit „+ Study“ lernt (Ausnahme: „Learn“ bei einer JLPT-Stufe); Sätze aus anderen Folgen stehen ohne Video da. Karten ohne Video zeigen den Text wie sonst. Die Schalter gelten pro Gerät. Wie groß das Video auf der Karte ist (klein oder über die ganze Breite), stellt jeder unter „Account“ ein. Dort lassen sich Videos samt Ton pro Gerät auch abschalten („Videos“: „Not on mobile data“ oder „Never“). Mobile Daten erkennen nur Chrome und verwandte Browser auf Android, auf dem iPhone und in Firefox bleibt „Never“. Geladen wird nur die Szene, nicht die Folge im Voraus. Die Szene der nächsten Karte lädt schon im Hintergrund,
- für Admins auf der Episodenseite „▶ Watch episode“.

Das Video läuft als HLS über den Watchabulary-Server (`/api/jellyfin/playback/...`), Jellyfin wandelt es dabei in H.264/AAC um und nimmt die japanische Tonspur. Der Jellyfin-Schlüssel bleibt auf dem Server.

#### Ganze Folgen schauen

„▶ Watch episode“ bzw. „▶ Watch movie“ auf der Folgenseite öffnet den Player (`frontend/src/views/WatchView.vue`, `frontend/src/watching.ts`).

- Jedes Wort im Untertitel lässt sich anklicken. Das Video hält an und zeigt die Bedeutung, „+ Learn“ nimmt das Wort in den Trainer auf, „Know it“ markiert es als gelernt. Beides lässt sich gleich wieder zurücknehmen. Schließt man das Wort, läuft das Video weiter.
- Tasten: Leertaste hält an, ← und → springen 5 Sekunden, A und D zur vorigen und nächsten Zeile, S blendet Untertitel aus, M schaltet stumm, F ist Vollbild.
- Der Player merkt sich je Gerät, wo man aufgehört hat. Die Qualität lässt sich je Gerät senken, nie über die des Admins hinaus. „Auto“ nimmt am Handy höchstens 720p.
- Unter „Account“ abgeschaltete Videos gelten auch hier.
- Zugriffsrechte prüft der Server bei jedem Videostück. Wird ein Titel gesperrt, endet auch eine laufende Wiedergabe.

Unter „Server settings“ → „Connections“ → „Media“ → „Videos“ stellt ein Admin für alle ein, in welcher Qualität Videos laufen (480p, 720p, 1080p oder Originalauflösung, Standard 1080p) und wie viele Sekunden eine Szene vor und nach dem Satz läuft (je 0 bis 10, Standard 2). Über Anfang und Ende des Videos geht sie nie hinaus.

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `JELLYFIN_URL` | leer | z. B. `https://jellyfin.example.org` |
| `JELLYFIN_API_KEY` | leer | API-Schlüssel aus dem Jellyfin-Dashboard |
| `ALLOW_REGISTRATION` | `true` | `false` verhindert neue Konten (Jellyfin-Login geht weiter) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | leer | Optional: Anmeldung über OpenID Connect |
| `OIDC_NAME` | `Single sign-on` | Beschriftung auf der Anmeldeseite, z. B. `Authentik` |
| `OIDC_ALLOW_SIGN_UP` | `true` | `false`: über OIDC melden sich nur Nutzer mit vorhandenem Konto an |
| `PASSWORD_LOGIN` | `true` | `false`: Anmeldung nur noch über OIDC, sobald ein Anbieter eingerichtet ist |
| `SECURE_COOKIES` | `false` | `true` hinter HTTPS (Reverse-Proxy) |
| `BETTER_AUTH_SECRET` | wird erzeugt | Geheimnis für die Sitzungen. Ohne Angabe beim ersten Start erzeugt und in `DATA_DIR/auth-secret` gespeichert |
| `BASE_URL` | aus der Anfrage | Öffentliche Adresse, z. B. `https://watchabulary.example.org`. Die Anmeldung geht auch ohne, solange die Seite direkt oder über einen Reverse-Proxy aufgerufen wird |
| `TRUSTED_ORIGINS` | leer | Weitere erlaubte Adressen für Anmeldeanfragen, kommagetrennt |
| `TMDB_API_KEY` | leer | Optional: TMDB-API-Key (v3) oder Lese-Token (v4) für Poster und Folgenbilder |
| `TMDB_LANGUAGE` | `en-US` | Sprache für TMDB-Suche und Bilder |
| `DEEPL_API_KEY` | leer | Optional: API-Key von DeepL für übersetzte Beispielsätze |
| `JIMAKU_API_KEY` | leer | Optional: API-Key von jimaku.cc für die Untertitelsuche |
| `OPENSUBTITLES_API_KEY` | leer | Optional: API-Key von opensubtitles.com für die Untertitelsuche |
| `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | leer | Optional: Konto für ein höheres Download-Limit |

### Zahlen für andere Programme (API-Token)

Unter „Account“ → „API access“ schaltet jeder Nutzer ein persönliches Token ein (Standard: aus), erzeugt es neu oder schaltet es wieder ab. Damit fragen andere Programme die aktuellen Zahlen des Kontos ab:

```bash
curl -H "Authorization: Bearer wb_…" https://watchabulary.example.org/api/v1/stats
```

```json
{
  "username": "marcel",
  "learningLanguage": "ja",
  "learningMode": "form",
  "due": { "total": 42, "new": 12, "learning": 3, "review": 27, "nextDueAt": "2026-12-23T07:10:00.000Z" },
  "today": { "reviews": 18, "newWords": 8, "remembered": 16 },
  "words": { "known": 310, "learning": 95 },
  "streak": { "current": 6, "longest": 21, "learnedToday": true },
  "total": { "reviews": 4120, "daysLearned": 58 }
}
```

- `due` und `words` gelten für die eingestellte Lernsprache, `today`, `streak` und `total` für alle Sprachen. `due.total` ist die Zahl aus der Kopfzeile der App. Der Tag beginnt um 4 Uhr in der Zeitzone des Browsers, mit dem das Token erzeugt wurde.
- Das Token darf nur diese eine Abfrage. Es gehört in den Header, nicht in die Adresse. Die App zeigt es nur einmal, der Server speichert nur einen Hash.

In Home Assistant (`configuration.yaml`), das Token mit `Bearer ` davor in `secrets.yaml`:

```yaml
rest:
  - resource: https://watchabulary.example.org/api/v1/stats
    headers:
      Authorization: !secret watchabulary_token
    scan_interval: 300
    sensor:
      - name: Watchabulary due cards
        value_template: "{{ value_json.due.total }}"
        unit_of_measurement: cards
```

### API

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `GET` | `/api/media` | Serien/Filme mit Episoden und Lernfortschritt (`progress`) |
| `GET` | `/api/up-next` | Serien, Filme und Bücher mit ihren Folgen, sortiert nach dem Anteil, den man schon versteht |
| `GET` | `/api/media/:id` | Eine Serie bzw. ein Film mit Folgen, Bildern (`artwork`) und Fortschritt |
| `GET` | `/api/media/:id/positions`, `/api/media-units/:id/positions` | Wo im Werk und seinen Folgen bzw. in einer Folge die Wörter welcher Lernstufe liegen |
| `POST` | `/api/media/:id/artwork` | Bilder von TMDB (neu) laden, optional `{ "tmdbId": 123, "type": "tv" }` |
| `GET` | `/api/progress` | Gesamtfortschritt über alle importierten Vokabeln |
| `GET` | `/api/stats?timeZone=` | Serie an Lerntagen, Wiederholungen pro Tag und Vorschau, `timeZone` z. B. `Europe/Berlin` |
| `GET` | `/api/jlpt` | JLPT-Übersicht pro Stufe (Liste, in Medien, gelernt, abgefragt, ausgewählt) |
| `GET` | `/api/jlpt/:level/vocabulary` | Wörter einer Stufe (`1` bis `5`), die in den Medien vorkommen |
| `GET` | `/api/kanji/:character` | Ein Kanji mit Bedeutungen, Lesungen, Strichen (SVG-Pfade) und den eigenen Wörtern damit |
| `GET` | `/api/words/:id/places` | Sätze mit einem Wort (Grundform) aus allen Medien, höchstens 50 |
| `GET` | `/api/words/:id/scene?previous=` | Zufällige Videostelle mit dem Wort, möglichst nicht wieder `previous` |
| `GET` | `/api/features` | Welche Dienste eingerichtet sind (`tmdb`, `jellyfin`) |
| `POST` | `/api/import` | Untertitel hochladen (multipart: `file`, `title`, `season`, `episode`, `type`, `replace`) |
| `GET` | `/api/media-units/:id` | Episode |
| `DELETE` | `/api/media-units/:id` | Episode löschen (nur Admins), mit der letzten auch die Serie |
| `PUT` | `/api/media-units/:id/subtitles` | Untertitel einer Episode durch eine Datei ersetzen (multipart: `file`, nur Admins) |
| `GET` | `/api/media-units/:id/vocabulary?mode=form\|lemma` | Vokabelliste (ohne `mode`: Einstellung des Nutzers) |
| `GET` | `/api/media-units/:id/comprehension` | Verstandener Anteil der gesprochenen Wörter und die 20 nützlichsten Wörter |
| `GET` | `/api/media-units/:id/vocabulary/:kind/:itemId/occurrences` | Alle Stellen einer Vokabel mit Satz und Zeit |
| `GET` | `/api/subtitles/:id/context` | Untertitel ±5 Sekunden um eine Stelle |
| `PUT` | `/api/progress/:kind/:itemId` | Lernstand (`new`, `learning`, `known` für „Learned“ von Hand, `ignored`) |
| `GET`/`PUT` | `/api/settings` | Lernmodus (`form` oder `lemma`), neue Karten pro Tag (`newCardsPerDay`) |
| `GET` | `/api/v1/stats` | Aktuelle Zahlen des Kontos, mit API-Token statt Anmeldung (siehe „Zahlen für andere Programme“) |
| `GET`, `POST`, `DELETE` | `/api/token` | Eigenes API-Token: Stand abfragen, (neu) erzeugen (`timeZone`), abschalten |
| `GET` | `/api/push` | Öffentlicher Schlüssel für Push-Nachrichten |
| `POST`, `PUT`, `DELETE` | `/api/push/device` | Erinnerung auf einem Gerät abfragen, einschalten (`endpoint`, `keys`, `time`, `timeZone`), ausschalten |
| `POST` | `/api/push/test` | Testnachricht an ein Gerät (`endpoint`) |
| `GET` | `/api/review/next?mediaUnitId=&mediaId=&season=&jlpt=&list=&prepare=&dayStart=` | Nächste Karte und Zähler (neu, lernen, wiederholen), optional nur für eine Folge, Serie oder Staffel (`season=none`: ohne Staffel) oder JLPT-Stufe (`jlpt`: `1` bis `5` oder `all`). `prepare=true` mit `mediaUnitId`: nur die nützlichsten Wörter der Folge. `list`: nur die Wörter einer Vokabelliste |
| `GET` | `/api/review/:progressId/scene?previous=` | Die nächste Videostelle zum Wort der Karte nach der Untertitelzeile `previous`, reihum |
| `GET` | `/api/review/counts?mediaUnitId=&mediaId=&season=&jlpt=&list=&dayStart=` | Nur die Zähler |
| `POST` | `/api/review/:progressId` | Karte bewerten (`rating`: `again`, `hard`, `good`, `easy`) |
| `GET`, `POST` | `/api/lists` | Eigene Vokabellisten mit Lernstand auflisten / anlegen (`name`, `description`, `author`) |
| `GET`, `PUT`, `DELETE` | `/api/lists/:id` | Eine Liste mit ihren Wörtern lesen, ändern, löschen |
| `GET` | `/api/lists/:id/export` | Liste als Datei |
| `POST` | `/api/lists/import` | Inhalt so einer Datei als neue Liste anlegen |
| `POST` | `/api/lists/:id/words` | Wort eintippen (`word`, optional `reading`, `meanings`, `note`) oder Wörter der App aufnehmen (`kind`, `ids`, optional `mediaUnitId`) |
| `PUT`, `DELETE` | `/api/lists/:id/words/:wordId` | Lesung, Bedeutungen und Notiz in der Liste ändern / Wort herausnehmen |
| `GET` | `/api/backup` | Eigenen Lernstand als Datei sichern |
| `POST` | `/api/backup/restore?mode=merge\|replace` | Backup wiederherstellen (multipart: `file`) |
| `GET` | `/api/export/anki?words=all\|started&dayStart=` | Karten des Trainers als Anki-Stapel (`.apkg`) |
| `POST` | `/api/export/anki/media` | Denselben Export mit Ton und Bild starten: `words`, `dayStart`, `audio`, `image` |
| `GET` | `/api/export/anki/media` | Fortschritt des eigenen Exports |
| `GET` | `/api/export/anki/media/file` | Fertige Datei |
| `DELETE` | `/api/export/anki/media` | Export abbrechen oder die Datei löschen |
| `GET` | `/api/subtitles/:id/words` | Alle Wörter einer Untertitelzeile mit Stelle, Grundform, Lesung und Bedeutungen in der eigenen Sprache |
| `GET` | `/api/subtitles/:id/translation?start=&end=` | Untertitelzeile und Wort darin, übersetzt von DeepL, mit den passenden Bedeutungen |
| `GET` | `/api/subtitles/:id/meanings?start=` | Was das Wort dort in den schon übersetzten Sätzen heißt, nach Bedeutung zusammengefasst |
| `PUT`, `DELETE` | `/api/media-units/:id/study` | Eine Folge lernen bzw. nicht mehr lernen |
| `PUT`, `DELETE` | `/api/media/:id/study?season=` | Serie, Film oder eine Staffel lernen, samt späterer Folgen, bzw. nicht mehr lernen |
| `GET` | `/api/jellyfin/library?search=` | Serien und Filme in Jellyfin |
| `GET` | `/api/jellyfin/series/:id/episodes` | Folgen einer Serie (mit `mediaUnitId`, falls importiert) |
| `GET` | `/api/jellyfin/items/:id/sources` | Versionen einer Folge mit Untertitel- und japanischer Tonspur |
| `GET` | `/api/jellyfin/items/:id/subtitle-search?source=` | Japanische Untertitel suchen, `source`: `jellyfin`, `opensubtitles` oder `jimaku` (nur Admins) |
| `POST` | `/api/jellyfin/import` | Untertitel aus Jellyfin importieren (`itemId`, `mediaSourceId`, `subtitleIndex` oder `remoteSubtitleId`, `replace`; mit `mediaUnitId` werden die Untertitel dieser Episode ersetzt) |
| `PUT` | `/api/media-units/:id/jellyfin` | Episode mit einem Jellyfin-Video verknüpfen oder lösen |
| `GET` | `/api/media-units/:id/lines` | Alle Untertitelzeilen einer Folge mit Lesungen |
| `POST` | `/api/media-units/:id/playback` | Ganze Folge zum Schauen vorbereiten, `quality` ist die Obergrenze des Geräts |
| `POST` | `/api/jellyfin/scenes/:subtitleId` | Szene zu einer Untertitelzeile vorbereiten |
| `GET` | `/api/jellyfin/playback/:id/scene.m3u8` | Video (HLS) einer vorbereiteten Szene oder Folge, nur ihre Stücke |
| `GET` | `/api/jellyfin/videos/:itemId/master.m3u8` | Video-Proxy (HLS) für ganze Folgen (nur Admins) |
| `DELETE` | `/api/jellyfin/playback/:id` | Wiedergabe beendet, Jellyfin hört auf umzuwandeln |
| `*` | `/api/auth/*` | Better Auth, u. a. `sign-up/email` (mit `username`), `sign-in/username`, `sign-out`, `get-session`, `change-password`, `list-accounts` |
| `GET` | `/api/auth/app-config` | Einrichtung nötig (`setupRequired`)? Registrierung offen? Jellyfin eingerichtet? |
| `POST` | `/api/auth/sign-in/jellyfin` | Anmeldung mit Jellyfin-Konto |
| `POST` | `/api/auth/sign-in/social`, `/api/auth/link-social` | Anmeldung über OIDC starten / Konto verknüpfen (`provider`: `oidc`) |
| `GET` | `/api/auth/callback/oidc` | Rückkehr vom OIDC-Anbieter |
| `POST` | `/api/auth/oidc/unlink` | OIDC-Verknüpfung lösen |
| `POST` | `/api/auth/set-password` | Passwort für ein Nur-Jellyfin-Konto festlegen |
| `GET`/`PUT` | `/api/admin/settings` | Server-Einstellungen (nur Admins) |
| `GET` | `/api/admin/words?filter=&search=&offset=` | Wörter verwalten, `filter`: `attention`, `all` oder `removed` (nur Admins) |
| `PUT` | `/api/admin/words/:id` | Lesung und Bedeutungen ändern: `{ reading, meanings }` (nur Admins) |
| `GET` | `/api/admin/words/:id/correction?occurrenceId=&before=&after=&baseForm=` | Vorschau einer Korrektur: betroffene Stellen, vorhandene Wörter, Vorschlag aus dem Wörterbuch (nur Admins) |
| `POST` | `/api/admin/words/:id/correction` | Stellen dem richtigen Wort zuordnen: `{ occurrenceId, before, after, baseForm, pos, reading, meanings, skip, only, remember }` (nur Admins) |
| `DELETE` | `/api/admin/words/:id/reports` | Meldungen zu einem Wort schließen (nur Admins) |
| `POST` | `/api/review/:id/report` | Wort der Karte melden: `{ reason, note, subtitleId, positionStart }`, `reason`: `word`, `meaning`, `reading` oder `other` |
| `PATCH` | `/api/admin/words` | Wörter entfernen oder zurückholen: `{ ids, removed }` (nur Admins) |
| `GET` | `/api/admin/words/:id/scene?previous=` | Zufällige Videostelle zum Wort, möglichst nicht die Untertitelzeile `previous` (nur Admins) |
| `GET` | `/api/admin/words/processing?language=` | Stand der Verarbeitung aller Wörter und geschätzter Verbrauch bei DeepL (nur Admins) |
| `POST` | `/api/admin/words/processing` | Alle Wörter einer Sprache neu verarbeiten (nur Admins) |
| `POST` | `/api/admin/words/:id/translation` | Bedeutungen von DeepL vorschlagen lassen, mit übersetzten Beispielsätzen (nur Admins) |
| `GET` | `/api/admin/deepl/usage` | Tarif, Verbrauch und Limit bei DeepL (nur Admins) |
| `GET` | `/api/admin/auto-import` | Automatischer Import: Stand und Folgen, die auf Untertitel warten (nur Admins) |
| `POST` | `/api/admin/auto-import/check` | Sofort nach neuen Folgen suchen (nur Admins) |
| `GET` | `/api/admin/dictionary` | Stand des Wörterbuchs (nur Admins) |
| `POST` | `/api/admin/dictionary/install` | Neuestes Wörterbuch im Hintergrund laden (nur Admins) |
| `GET` | `/api/admin/version` | Laufende Version, im Docker-Image auch der Commit (nur Admins) |
| `GET`/`POST` | `/api/admin/users` | Benutzer auflisten / anlegen (nur Admins) |
| `PATCH`/`DELETE` | `/api/admin/users/:id` | Admin-Rechte ändern (`isAdmin`) / Konto löschen (nur Admins) |
| `PUT` | `/api/admin/users/:id/access` | Zugriff ändern: `{ libraries, maxAge, allowUnrated, titles: [{ mediaId, allowed }] }`, `libraries: null` = alle (nur Admins) |
| `GET`/`PUT` | `/api/admin/default-access` | Zugriff neuer Konten, gleicher Aufbau (nur Admins) |
| `GET` | `/api/admin/titles` | Alle Titel mit Altersfreigabe (nur Admins) |
| `PUT` | `/api/admin/titles/:id/age-rating` | Altersfreigabe setzen: `{ ageRating }`, `null` = automatisch (nur Admins) |
| `POST` | `/api/admin/titles/age-ratings` | Altersfreigaben aus Jellyfin und von TMDB laden (nur Admins) |
| `POST` | `/api/admin/users/:id/password` | Neues Passwort setzen (`newPassword`), beendet alle Sitzungen (nur Admins) |

Alle Routen außer `/api/health` und `/api/auth/*` verlangen eine Anmeldung, `/api/v1/stats` stattdessen das persönliche API-Token.

## Tests

```bash
npm test               # Backend und Frontend (Vitest), mit SQLite
npm run test:postgres -w backend   # dasselbe mit Postgres, läuft ohne Server im Testprozess
npm run typecheck      # Backend und Frontend
```
