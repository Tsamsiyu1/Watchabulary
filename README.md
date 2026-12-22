# Watchabulary

Japanisch lernen mit den Untertiteln der Serien und Filme, die man sowieso schaut.
Eine SRT-Datei wird importiert, in Lerneinheiten zerlegt und mit Bedeutungen aus JMdict angereichert.
Danach lässt sich genau das Vokabular einer Episode lernen.

## Aufbau

```
frontend/                Vue 3 + TypeScript + Vite
backend/
  src/
    cli/                 Kommandozeilen-Werkzeuge (Import, Migrationen)
    db/                  Drizzle-Schema und Verbindung (SQLite)
    import/              Import von Untertiteln
    media/               Serien, Filme, Episoden
    server/              Fastify-API (und Auslieferung des Frontends)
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
- **Form** (`word_forms`), so wie sie im Text steht, z. B. 食べました, mit erkannter Grammatik (`polite · past`)

Pro Nutzer ist einstellbar (`users.learning_mode`), ob jede Form einzeln (`form`, Standard) oder nur die Grundform (`lemma`) gelernt wird.
`getEpisodeVocabulary()` liefert die Liste einer Episode im jeweiligen Modus.

## Vokabeltrainer (Spaced Repetition)

Wörter mit dem Status „Learning“ landen im Trainer. In einer Episode nimmt „Add all new to trainer“ sämtliche noch nicht bewerteten Vokabeln auf, in der Reihenfolge, in der sie vorkommen. Gelernt wird wie in Anki:

- Vorderseite: das Wort und ein Satz aus den Untertiteln, in dem es vorkommt. Rückseite: Lesung, Grundform, Grammatik, Bedeutungen und weitere Beispielsätze mit Fundstelle.
- Bewertung mit Again / Hard / Good / Easy (Tasten 1 bis 4, Leertaste deckt auf und bewertet mit „Good“). Unter jedem Knopf steht, wann die Karte wiederkommt.
- Geplant wird mit [FSRS](https://github.com/open-spaced-repetition/ts-fsrs) (Modell FSRS-7, Ziel 90 % Behaltensquote, Lernschritte 1 und 10 Minuten). Lernkarten, die in den nächsten 20 Minuten fällig werden, werden vorgezogen, wenn sonst nichts ansteht.
- Neue Karten sind pro Tag begrenzt (Standard 20, einstellbar unter „Account“). Der Lerntag beginnt wie in Anki um 4 Uhr morgens.
- Gelernt wird im eingestellten Lernmodus (Formen oder Grundformen), auf Wunsch nur für eine Episode.
- Jede Bewertung wird in `review_logs` gespeichert, damit sich die FSRS-Parameter später auf den eigenen Verlauf optimieren lassen.

## Dashboard und Lernfortschritt

Die Startseite zeigt Serien und Filme als Poster (wie in Jellyfin), jeweils mit Prozent und Fortschrittsbalken. Oben steht der Gesamtstand, daneben die JLPT-Übersicht. Ein Klick auf eine Serie öffnet die Serienseite mit Hintergrundbild, Staffelpostern und den Folgen als Vorschaubilder.

- Der Lernstand hängt am Wort, nicht an der Folge: Wer ein Wort lernt, hat es überall gelernt, wo es vorkommt. Eine neue Folge startet also nicht bei 0 %, wenn man ihre Wörter schon kennt.
- **Gelernt** = „Known“ oder im Trainer bestanden (Karte in der Wiederholungsphase). **In Arbeit** = im Trainer, aber noch in den Lernschritten. Ignorierte Wörter zählen nicht mit.
- Bei einer Serie zählt jede Vokabel einmal, auch wenn sie in vielen Folgen vorkommt. Funktionswörter (Partikel, Hilfsverben) sind ausgenommen.
- Gezählt wird im eingestellten Lernmodus (Formen oder Grundformen).

### JLPT

Jede Vokabel bekommt, wenn bekannt, ihre JLPT-Stufe (N5 bis N1) als Abzeichen: in der Vokabelliste, im Seitenpanel und auf der Lernkarte. Die Übersicht zeigt pro Stufe, wie viele Wörter der Liste gelernt sind, wie viele in Arbeit und wie viele in den eigenen Medien vorkommen.

Die Listen stammen von Jonathan Waller (tanos.co.uk) in der Aufbereitung von [stephenmk/yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab) mit JMdict-IDs, Lizenz CC BY-SA 4.0 (siehe `backend/resources/README.md`). Zugeordnet wird über die JMdict-ID, sonst über Schreibung und Lesung. Die offiziellen JLPT-Listen gibt es seit 2010 nicht mehr, die Stufen sind also eine gute Näherung.

### Bilder (Jellyfin oder TMDB)

- Aus Jellyfin importierte Folgen und Filme nehmen die Bilder direkt aus Jellyfin: Serienposter, Hintergrund, Staffelposter und Folgenbild. Sie laufen über den Watchabulary-Server, das Jellyfin-Token bleibt dort.
- Für hochgeladene Untertitel holt der Server die Bilder von [TMDB](https://www.themoviedb.org/), wenn `TMDB_API_KEY` gesetzt ist: nach Titel gesucht, inklusive Staffelposter und Folgenbilder. Hat die Suche das falsche Ergebnis gefunden, lässt sich auf der Serienseite die TMDB-ID angeben („Load images from TMDB“).
- Ohne Bild gibt es einen farbigen Platzhalter mit dem Titel.

## Tokenizer

Die Zerlegung in Wörter übernimmt [Lindera](https://github.com/lindera/lindera) mit dem eingebetteten UniDic-Wörterbuch (`lindera-wasm-unidic-nodejs`).
UniDic liefert pro Wort Grundform, Lesung und Konjugationsform, erkennt viele Eigennamen und läuft ohne externe Dienste.
Lesungen werden in dieser Reihenfolge gesetzt: UniDic (passend zum Kontext), JMdict, Furigana aus dem Untertitel.

## Einrichtung

Voraussetzung: Node.js 24 oder neuer (ts-fsrs 6 verlangt das).

```bash
npm install
npm run db:migrate -w backend
```

### Wörterbuch (JMdict)

Für Bedeutungen und Lesungen wird [jmdict-simplified](https://github.com/scriptin/jmdict-simplified) benötigt.
Die Datei `jmdict-all-*.json` (enthält auch deutsche Bedeutungen) nach `data/jmdict/` legen.
Beim ersten Import wird daraus ein Index unter `data/jmdict/db` gebaut, das dauert einige Minuten.

Optional, aber für Anime sehr nützlich: `jmnedict-all-*.json` (Namenswörterbuch) aus demselben Release ebenfalls nach `data/jmdict/` legen.
Dann bekommen auch Figuren- und Ortsnamen Lesung und Erklärung (z. B. 目暮 → めぐれ, „Megure (surname)“).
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
| `MEANING_LANGUAGES` | `eng,ger` |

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

## App starten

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

Beim ersten Start führt die App auf eine Einrichtungsseite, auf der das Admin-Konto angelegt wird. Das geht auch mit `ALLOW_REGISTRATION=false`. In bestehenden Installationen wird das älteste Konto Administrator.

Nur Admins können Untertitel importieren und die gemeinsame Bibliothek ändern (Folgen löschen, Bilder neu laden, Videos verknüpfen). Unter „Server settings“ (Zahnrad oben rechts, `/settings`) verwalten sie Benutzer (anlegen, Passwort zurücksetzen, Admin-Rechte, löschen) und stellen Registrierung, Jellyfin und TMDB ein. Änderungen wirken sofort. Ist eine Umgebungsvariable gesetzt (`ALLOW_REGISTRATION`, `JELLYFIN_URL`, `TMDB_API_KEY`, `TMDB_LANGUAGE`), hat sie Vorrang und die Einstellung ist in der App gesperrt.

Jeder Nutzer braucht ein Konto. Die Anmeldung läuft über [Better Auth](https://www.better-auth.com) (`backend/src/auth`). Standard ist ein eigenes Konto mit Benutzername und Passwort (Sitzung per HttpOnly-Cookie, 30 Tage gültig, Anmeldeversuche begrenzt).
Untertitel und Wörter sind für alle gemeinsam, Lernstand und Lernmodus gehören jedem Nutzer selbst.

Optional lässt sich ein Jellyfin-Server anbinden (`JELLYFIN_URL`). Dann kann man

- sich direkt mit dem Jellyfin-Konto anmelden (beim ersten Mal wird ein Konto angelegt), oder
- ein bestehendes Konto unter „Account“ mit Jellyfin verknüpfen.

Ohne `JELLYFIN_URL` gibt es nur eigene Konten. Wer bisher ohne Konto gearbeitet hat: Das erste registrierte Konto übernimmt den bisherigen Lernstand.

#### Folgen aus Jellyfin und Szenen zu jeder Vokabel

Mit verknüpftem Jellyfin-Konto gibt es in der Bibliothek „Import from Jellyfin“: Serie oder Film suchen, dann einzelne Folgen oder alle neuen Folgen einer Serie importieren. Die japanische Untertitelspur holt Jellyfin direkt aus der MKV (oder aus einer externen Datei). Bild-Untertitel (PGS, VobSub) gehen nicht, dafür braucht es Text-Untertitel (ASS, SRT).

Importierte Folgen sind mit dem Video verknüpft. Dann gibt es

- in der Vokabelliste bei jedem Vorkommen ▶: spielt die Szene ab (2 Sekunden Vorlauf, hält nach dem Satz an, „Keep watching“ läuft weiter),
- im Trainer „▶ Watch scene“ (Taste S) zum Beispielsatz,
- auf der Episodenseite „▶ Watch episode“.

Das Video läuft als HLS über den Watchabulary-Server (`/api/jellyfin/videos/...`), Jellyfin wandelt es dabei in H.264/AAC um und nimmt die japanische Tonspur. Das Jellyfin-Token des Nutzers bleibt auf dem Server.

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `JELLYFIN_URL` | leer | z. B. `https://jellyfin.example.org` |
| `ALLOW_REGISTRATION` | `true` | `false` verhindert neue Konten (Jellyfin-Login geht weiter) |
| `SECURE_COOKIES` | `false` | `true` hinter HTTPS (Reverse-Proxy) |
| `BETTER_AUTH_SECRET` | wird erzeugt | Geheimnis für die Sitzungen. Ohne Angabe beim ersten Start erzeugt und in `DATA_DIR/auth-secret` gespeichert |
| `BASE_URL` | aus der Anfrage | Öffentliche Adresse, z. B. `https://watchabulary.example.org` |
| `TRUSTED_ORIGINS` | leer | Weitere erlaubte Adressen für Anmeldeanfragen, kommagetrennt |
| `TMDB_API_KEY` | leer | Optional: TMDB-API-Key (v3) oder Lese-Token (v4) für Poster und Folgenbilder |
| `TMDB_LANGUAGE` | `en-US` | Sprache für TMDB-Suche und Bilder |

### API

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `GET` | `/api/media` | Serien/Filme mit Episoden und Lernfortschritt (`progress`) |
| `GET` | `/api/media/:id` | Eine Serie bzw. ein Film mit Folgen, Bildern (`artwork`) und Fortschritt |
| `POST` | `/api/media/:id/artwork` | Bilder von TMDB (neu) laden, optional `{ "tmdbId": 123, "type": "tv" }` |
| `GET` | `/api/progress` | Gesamtfortschritt über alle importierten Vokabeln |
| `GET` | `/api/jlpt` | JLPT-Übersicht pro Stufe (Liste, in Medien, gelernt, in Arbeit) |
| `GET` | `/api/features` | Welche Dienste eingerichtet sind (`tmdb`, `jellyfin`) |
| `POST` | `/api/import` | Untertitel hochladen (multipart: `file`, `title`, `season`, `episode`, `type`, `replace`) |
| `GET` | `/api/media-units/:id` | Episode |
| `DELETE` | `/api/media-units/:id` | Episode löschen |
| `GET` | `/api/media-units/:id/vocabulary?mode=form\|lemma` | Vokabelliste (ohne `mode`: Einstellung des Nutzers) |
| `GET` | `/api/media-units/:id/vocabulary/:kind/:itemId/occurrences` | Alle Stellen einer Vokabel mit Satz und Zeit |
| `GET` | `/api/subtitles/:id/context` | Untertitel ±5 Sekunden um eine Stelle |
| `PUT` | `/api/progress/:kind/:itemId` | Lernstand (`new`, `learning`, `known`, `ignored`) |
| `GET`/`PUT` | `/api/settings` | Lernmodus (`form` oder `lemma`), neue Karten pro Tag (`newCardsPerDay`) |
| `GET` | `/api/review/next?mediaUnitId=&dayStart=` | Nächste Karte und Zähler (neu, lernen, wiederholen) |
| `GET` | `/api/review/counts?mediaUnitId=&dayStart=` | Nur die Zähler |
| `POST` | `/api/review/:progressId` | Karte bewerten (`rating`: `again`, `hard`, `good`, `easy`) |
| `POST` | `/api/media-units/:id/deck` | Alle neuen Vokabeln der Episode in den Trainer |
| `GET` | `/api/jellyfin/library?search=` | Serien und Filme in Jellyfin |
| `GET` | `/api/jellyfin/series/:id/episodes` | Folgen einer Serie (mit `mediaUnitId`, falls importiert) |
| `GET` | `/api/jellyfin/items/:id/sources` | Versionen einer Folge mit Untertitel- und japanischer Tonspur |
| `POST` | `/api/jellyfin/import` | Untertitel aus Jellyfin importieren (`itemId`, `mediaSourceId`, `subtitleIndex`, `replace`) |
| `PUT` | `/api/media-units/:id/jellyfin` | Episode mit einem Jellyfin-Video verknüpfen oder lösen |
| `GET` | `/api/jellyfin/videos/:itemId/master.m3u8` | Video-Proxy (HLS) für Szenen und ganze Folgen |
| `*` | `/api/auth/*` | Better Auth, u. a. `sign-up/email` (mit `username`), `sign-in/username`, `sign-out`, `get-session`, `change-password`, `list-accounts` |
| `GET` | `/api/auth/app-config` | Einrichtung nötig (`setupRequired`)? Registrierung offen? Jellyfin eingerichtet? |
| `POST` | `/api/auth/sign-in/jellyfin` | Anmeldung mit Jellyfin-Konto |
| `POST` | `/api/auth/jellyfin/link`, `/api/auth/jellyfin/unlink` | Konto mit Jellyfin verknüpfen / lösen |
| `POST` | `/api/auth/set-password` | Passwort für ein Nur-Jellyfin-Konto festlegen |
| `GET`/`PUT` | `/api/admin/settings` | Server-Einstellungen (nur Admins) |
| `GET`/`POST` | `/api/admin/users` | Benutzer auflisten / anlegen (nur Admins) |
| `PATCH`/`DELETE` | `/api/admin/users/:id` | Admin-Rechte ändern (`isAdmin`) / Konto löschen (nur Admins) |
| `POST` | `/api/admin/users/:id/password` | Neues Passwort setzen (`newPassword`), beendet alle Sitzungen (nur Admins) |

Alle Routen außer `/api/health` und `/api/auth/*` verlangen eine Anmeldung.

## Tests

```bash
npm test               # Backend (Vitest)
npm run typecheck      # Backend und Frontend
```
