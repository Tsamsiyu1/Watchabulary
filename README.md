# Watchabulary

Learn Japanese or English with the subtitles of the shows and movies you watch anyway, and with the books you read.
A subtitle file or a book (EPUB, MOBI) is imported, split into learning units and enriched with meanings from a dictionary.
After that, you can learn exactly the vocabulary of one episode or chapter.

## Structure

```
frontend/                Vue 3 + TypeScript + Vite
backend/
  src/
    cli/                 Command-line tools (import, migrations)
    anki/                Export as an Anki deck
    backup/              Back up and restore learning progress
    bookorbit/           Client for BookOrbit
    db/                  Drizzle schema and connection (SQLite or Postgres)
    import/              Import of subtitles and books
    reminders/           Notifications about due cards and new episodes (web push)
    media/               Shows, movies, episodes, books
    server/              Fastify API (also serves the frontend)
    lib/books/           EPUB and MOBI parsers, chapters, sentences
    lib/japanese/        Tokenizer (Lindera + UniDic), grammar detection, JMdict
    lib/english/         Tokenizer (winkNLP), base forms, WikDict
    kanji/               Kanji view: KANJIDIC2, stroke order, your own words
    lib/subtitles/       SRT/VTT parser, cleanup, sentence context
    lists/               Custom vocabulary lists, export and import as a file
    users/               User settings (learning mode), user management, access to media
    vocabulary/          Vocabulary lists per episode
  test/                  Vitest
  drizzle/               SQL migrations for SQLite
  drizzle-postgres/      SQL migrations for Postgres
data/                    Local data (not in Git): database, JMdict, WikDict
```

## Languages

After signing in for the first time, each user first chooses their own language (German or English) and then the language they want to learn (Japanese or English). Both can be changed under "Account" → "Languages". For now, learning English only works with German as your own language.

After the languages, a new account goes through the settings for the vocabulary trainer, the learning methods and (with Jellyfin connected) videos, followed by a short tutorial (`frontend/src/views/WelcomeView.vue`). Everything is preset with the defaults. Until that is finished (`users.setup_done`), every page leads there. Accounts that had already chosen a language before version 0.25 skip it. The tutorial can be opened again under "Account" → "Tutorial".

- The interface, meanings and sentences translated with DeepL appear in your own language, and so do error messages and the reminders on your phone. Before signing in, the language of the browser counts. If a Japanese word has no German meaning, the English one is shown.
- Anki decks always have English field names and grammar labels. To Anki, other field names would be a different note type, and cards you already imported could no longer be updated.
- Library, trainer, statistics and lists only show the language you are learning. When you switch, your progress in the other language is kept.
- You can only choose languages that already have something to learn, meaning words from imported titles or your own lists. On a new server, the admin therefore only chooses their own language at first, and the language to learn after the first import.
- Under "Server settings" → "Languages", an admin decides which learning languages are active, at least one. Anyone learning a language that gets switched off chooses again. Titles and progress are kept and come back when it is switched on again.
- An admin sets the language during import. The same show can exist in both languages, in which case it counts as two works.
- English words have a CEFR level (A1 to C2) instead of a JLPT level. The overview, word lists and "Learn" work with it in the same way. The lists are CEFR-J and Octanove (see `backend/resources/README.md`).
- Anyone who already had an account before version 0.9 keeps learning Japanese with English meanings.

The languages are defined in `backend/src/languages.ts` and `frontend/src/languages.ts`. Another learning language needs an entry there, plus a text analysis and a dictionary in `backend/src/lib/language-tools.ts`.

### Interface texts

The code contains the English texts, which are also the keys of the translations: `t("Save")`, with placeholders `t("Delete {name}?", { name })`, with singular and plural `t("{n} word|{n} words", { n })`. A new text needs its translation in `frontend/src/i18n/de.ts`, otherwise the type check fails. The server always answers in English, and the interface translates its messages with `frontend/src/i18n/de-server.ts`. A test checks whether one is missing there.

Another interface language needs:

1. an entry in `nativeLanguages` in both `languages.ts` files,
2. a file like `de.ts` along with `de-server.ts`, and an entry in `loaders` and `locales` in `frontend/src/i18n/index.ts`,
3. the notification texts in `backend/src/reminders/messages.ts`,
4. if possible, meanings in this language, otherwise the English ones are shown.

## Learning mode: forms or base forms

Every vocabulary item is recorded twice:

- **Base form** (`lemmas`), e.g. 食べる, with reading and meanings
- **Form** (`word_forms`), as it appears in the text, e.g. 食べました, with the detected grammar (`polite · past`)

Each user can choose (`users.learning_mode`) whether to learn every form separately (`form`, the default) or only the base form (`lemma`).
`getEpisodeVocabulary()` returns the list of an episode in the respective mode.

## Vocabulary trainer (spaced repetition)

Words with the status "Learning" end up in the trainer. The easiest way is "+ Study" on the image of a show, season, episode or movie: all vocabulary from it that you haven't rated yet goes into the trainer automatically, including words from episodes imported later. Press it again, and words that were only there for this reason and have never come up are taken out again. Words you have started stay. "Review this series", "Review this season" and "Review this episode" only ask for the words in them. New words always come up in the order in which they appear in the show, even if they were added individually or later. A card shows at most three example sentences. If the word occurs more often, three are picked at random, different ones at each review; selected episodes, titles you are learning and places with video take priority. After that, sentences in which you already know all the other words come first (learned, or past the learning steps in the trainer), otherwise those with the fewest new words. You can change the order of new words under "Account" with "Order of new words": "Easy words first" sorts the new words of the show, season or episode by JLPT level (N5 first, words without a level last, and within a level as in the show). "Most common words first" starts with those that occur most often there, or across all shows if nothing is selected. With several shows, the one added first comes first. Due reviews take priority. The daily limit for new cards still applies. Once it is reached, the trainer offers to learn 5, 10 or 20 more new words today without changing the limit. Learning works as in Anki:

- Front: the word and a sentence from the subtitles in which it occurs. With video, the sentence is shown as a subtitle in the picture. Back: first the word with its meanings from the dictionary, then base form, what the word means in this sentence, grammar, all meanings and up to two more example sentences with their source. The translation of the sentence appears as a second subtitle in the picture, or below the sentence without video. The JLPT level and the state of the card are at the top next to the number of cards left.
- Once the answer is revealed, you can click every word in the sentence, including in the other example sentences. Below it you see the base form, reading, grammar and meanings in your own language (or the English ones if the dictionary has none in it). With DeepL, you also see what the word means in this sentence and which dictionary meaning fits. Proper names the dictionary doesn't know and words removed by the admin are left out.
- "Grammar in this sentence" lists the sentence patterns of the top sentence, such as 〜てしまう or 〜なければならない, with a short meaning and an explanation in your own language that you can expand. So far this is only available for Japanese. The rules are in `backend/src/lib/japanese/patterns.ts`, the texts in `pattern-texts.ts`. Ambiguous cases deliberately get no hint. A new pattern needs both, plus a sentence in `backend/test/patterns.test.ts`.
- "Fill the gap" behind the gear at the top turns the card into a cloze exercise: you hear the scene, the word is missing from the sentence, and you type it (`backend/src/review/typed-answer.ts`).
  - Japanese can be typed in kanji, kana or romaji, in all common romanizations (shi/si, tsu/tu, ō/ou/oo). Long vowels and double consonants have to be right, so "tokyo" is not enough for とうきょう. Other spellings of the same word count (分かる for わかる), words that sound the same but use the wrong kanji don't.
  - For sentences without audio, such as those from books, the meaning is shown as a hint. With audio, "Show meaning" reveals it. Pressing Enter in the empty field plays the scene again.
  - The card is then revealed and tells you whether the answer was right or only the form was different. You still rate it yourself; the matching rating is outlined and assigned to the space bar and Enter.
  - The switch applies per device. Combined with "Listening", the picture stays hidden until you answer, but the sentence with the gap is still shown.
- Rate with Again / Hard / Good / Easy (keys 1 to 4; the space bar reveals the answer and rates it "Good"). Each button shows when the card will come back.
- Scheduling uses [FSRS](https://github.com/open-spaced-repetition/ts-fsrs) (model FSRS-7, target retention 90%, learning steps of 1 and 10 minutes). If nothing else is due, cards in the learning steps wait until they are due again and then appear automatically. "Repeat … now" brings forward those of the next 20 minutes, each of them once.
- New cards are limited per day (20 by default, adjustable under "Account"). As in Anki, the learning day starts at 4 a.m.
- You learn in the learning mode you have set (forms or base forms), optionally for one episode only.
- You learn new words in rounds first (`backend/src/review/new-word-round.ts`, order of the steps in `frontend/src/round.ts`), and only then do they become normal cards. Under "Account" → "Vocabulary trainer" → "How you learn new words", everyone can switch to single cards as in Anki instead.
  - A round has 2 or 3 new words (one only if no other is left). You first see all of them, each with everything on its card. Then each word gets one task for choosing (its meaning, or what the sentence you hear means), and finally each gets one for typing it into the sentence. Which ones depends on your learning methods, see below. After a mistake, the task comes again a little later.
  - A word is only saved once it is through all its tasks, and then follows the normal schedule: without a mistake it is rated "Hard" and comes back the next day, with one it is rated "Again" and comes back after a minute. "I know this word" rates it "Easy" and skips the tasks. If you stop halfway, the remaining words are still new.
  - Order, daily limit and the selected episode, show, list or level apply as for single cards. Due reviews come first.
- The exam comes on top of reviewing (`backend/src/review/exam.ts`). Once at least 5 words are past the learning steps and not due, the home page offers an exam, and so does the trainer when nothing is due, on exactly those words, limited to the same episode, show, list or level as the review.
  - It has up to 20 words, the most recently practised first, each asked once: half of them by typing the missing word, the rest by choosing out of four answers.
  - Under "Account" → "Learning methods", everyone can switch each kind of task on or off (`users.exam_tasks`). At least one stays on, and by default all are. The choice applies to exams, brushing up and rounds of new words. Anyone who had already chosen tasks keeps that choice when an update adds new ones.
    - "Fill the gap": type the missing word into the sentence, with its meaning as a hint (same rules as "Fill the gap" on the card).
    - "Multiple choice": pick the meaning of a word, shown with its whole sentence, or the word missing from a sentence.
    - "Listening, sound only", words: hear the scene and type the missing word.
    - "Listening, sound only", sentences: only hear the sentence and pick what it means. The text appears with the answer.
    - "Listening with video", again for words and for sentences: the same two tasks, but you also see the scene. Subtitles from Jellyfin are never shown in it. Only text that is part of the picture itself stays visible.
  - Listening needs a scene with sound. For sentences without one (such as those from books), and on devices where videos are switched off, another task takes its place. If a scene fails to load, the sentence is shown as text.
  - Listening to sentences needs their translation (`backend/src/review/sentence-choice.ts`). Sentences already translated go first, and the wrong answers come from saved translations. Only what is missing is sent to DeepL (at the start also a few sentences of the other words in the round, so that there are enough answers), in the same form the flashcard uses, so it is not paid for twice. If DeepL doesn't answer within four seconds or its quota is used up, there is another task instead.
  - A right answer leaves the schedule as it is, and the word is not examined again. A wrong one counts as "Again": the word comes back after about 10 minutes and then in another exam. "Count as correct" is there for typos, other words that fit and sentences you only misheard elsewhere.
  - At the end you see the score and the words you got wrong. Each word is saved as you go on, so if you stop halfway, the rest stay for the next exam.
- "Brush up" (also in `backend/src/review/exam.ts`) repeats learned words at any time, even when nothing is due: from the home page, the trainer, a show, season, book, episode, list or level. It uses the same tasks as the exam, up to 20 words per round, as often as you like.
  - It covers all words past the learning steps that are not due, starting with those most likely forgotten: the ones for which the largest part of the wait until the next review has passed. Words you have just brushed up go to the back, so the next round brings others.
  - A right answer changes nothing about the schedule, it is only noted when the word was last seen. A wrong one counts as "Again", as in the exam.
- Every rating is stored in `review_logs`, so that the FSRS parameters can later be optimized for your own history.

## On your phone

Watchabulary can be added to the home screen as an app (PWA). This requires an HTTPS address and a connection to the server; it doesn't work offline.

- **Android (Chrome, Edge)**: "Account" → "Install app", or "Install app" in the browser menu.
- **iPhone and iPad**: in Safari, "Share" → "Add to Home Screen".

If you open the site in the browser on a phone or tablet, you are offered the installation automatically, and after "Not now" only again after 30 days. Chrome only enables the "Install app" button after a short period of use; until then, the way via the browser menu is described there.

Phones and narrow windows (up to 720 px) have their own layout: navigation at the bottom instead of a header, larger text and buttons, and a card that fills the screen while you learn. Learning mode, server settings and signing out are found under "Account" there. The rules for this are collected at the end of `frontend/src/style.css`. `frontend/src/layout.ts` recognizes phones by the device, so the view also appears in landscape and with "Desktop site" switched on. Tablets keep the wide view.

Under "Account" → "Phone app and reminders", you choose for each device what it notifies you about. Each item can be switched on and off by itself:

- **Daily reminder** at a time of your choice (the device's local time), if cards are due.
- **Second reminder in the evening**, only if you haven't learned anything that day.
- **Too many reviews**, as soon as more than the chosen number of words are due. It comes again once the number has been lower in between, or on the next day, and not while you are learning.
- **New episodes** of series you are learning. Several episodes imported at once arrive as one message, about ten minutes after the last one.
- **"Remind me later" button** in the notification, with the time until the next one.
- **Quiet hours**, in which "Too many reviews" and "New episodes" wait.

On the iPhone, this only works once the app has been opened from the home screen (iOS 16.4 or later). "Send a test" sends a message right away. Signing out switches off the notifications on that device.

If notifications on Android show the icon of the browser, the app is only a shortcut or runs in the browser. Remove it from the home screen and choose "Add to Home screen" → "Install" in the Chrome menu. Only an installed app is shown by Android as the sender.

The messages are encrypted and sent through the browser's push service. For this, the server must be able to reach `fcm.googleapis.com` (Chrome), `*.push.apple.com` (Safari), `*.push.services.mozilla.com` (Firefox) or `*.notify.windows.com` (Edge). There is nothing to set up: the server generates the required key itself and stores it in the database (`server_settings`, `vapidKeys`).

## Backup and Anki

Under "Account", each user can save their own learning progress as a file (`.json.gz`): words with FSRS cards, all ratings, custom vocabulary lists, settings including appearance, and which shows, seasons and episodes they are learning. Subtitles, images and the account are not included. To back up the whole server, back up `DATA_DIR` and, if used, Postgres.

- When restoring, either the newer state of each word wins ("Combine"), or the backup replaces everything ("Replace"). The settings are only restored when replacing, or if the account hasn't learned anything yet.
- Words and shows are stored in the file by name, not by ID. A backup can therefore also be restored on another server, with SQLite as well as with Postgres. Missing words are created, and example sentences appear once the episodes are imported. If a show you are learning is still missing, the app tells you.
- A backup never changes existing words, because they apply to all users. For users without admin rights, missing words are only created if the app's own text analysis confirms them, with the meaning from the dictionary.
- Vocabulary lists come back with their own readings, meanings, notes and sources. With "Combine", an existing list stays as it is and only gains missing words.
- If an admin has corrected a wrongly detected word since the backup and had the correction remembered, the progress goes straight to the right word. The corrections themselves apply to the whole server and are not part of a user's backup, and neither are reported words, API tokens and devices for reminders.
- A new column for learning progress also has to be added in `backend/src/backup/`. If older versions can then no longer read the file, increase `BACKUP_VERSION` there. Backups with one of the listening methods selected can only be read by version 0.16 or later, with video by 0.17 or later.

"Export to Anki" writes the trainer's cards (in the learning mode you have set) as an `.apkg` file that Anki, AnkiDroid and AnkiMobile open directly: word, reading as furigana, meaning, base form, grammar, JLPT level and an example sentence with its source. Intervals and due dates are included; Anki takes them over with "Import any learning progress". A later export updates the same notes.

With Jellyfin connected, you can add audio and images individually, unless an admin has switched that off for your account. Both are off at first:

- The audio is the subtitle line in the audio track of the language you are learning (MP3, mono), and the image is taken from the middle of it (JPEG, at most 640 × 360). Both are on the back of the card.
- Example sentences with video then take priority. Words without video are included without audio and image. As everywhere, only titles your account has access to count.
- Each scene takes about a second, because Jellyfin has to convert it. The export therefore keeps running in the background, with at most two scenes at a time, and the finished file is available in the server's temporary folder for twelve hours. A restart cancels it.
- A later export without audio and images empties the two fields in Anki again.
- The note type has two more fields for this than in older exports. If you have already imported one, choose "Merge notetypes" once and "Always" for "Update notes" at the next import in Anki, otherwise Anki leaves the existing cards unchanged. Your progress in Anki is kept.

## Dashboard and learning progress

The dashboard (the home page) shows what is due today, your overall progress, how many words you already know in total, the JLPT overview and the 12 most recently added titles. A show moves to the front again when it gets a new episode.

The library (`/library`) shows shows, movies and books as posters (as in Jellyfin), each with a percentage and a progress bar. You can search by title or author, filter by [library](#libraries) and by whether you study a title, and sort by title, date added or progress. The selection stays until you reload the app. Clicking a show opens its page with a background image, season posters and the episodes as thumbnails.

- Progress belongs to the word, not the episode: once you learn a word, you have learned it everywhere it occurs. A new episode therefore doesn't start at 0% if you already know its words.
- **Learned** (blue) = marked by hand with "Learned" (it is then not asked), or so solid in the trainer that at least 90 days lie between two reviews (`LEARNED_AFTER_DAYS`). A wrong answer sets the word back. **Currently learning** (yellow) = already reviewed, but due again within the next three months. **In progress** (orange) = selected for learning, never reviewed. Ignored words don't count.
- For a show, each vocabulary item counts once, even if it occurs in many episodes. Function words (particles, auxiliary verbs) are excluded.
- Counting follows the learning mode you have set (forms or base forms).

### Bars by position

The bars of episodes, movies, chapters and whole works don't fill from the left but show where the words are, as in a torrent client (`backend/src/vocabulary/positions.ts`, `frontend/src/positions.ts`).

- The bar has 100 segments. There is as much of each color as the percentage says, placed where the words of that stage are most concentrated. Where nothing learnable is spoken, the preceding color continues.
- For a show or a book, all episodes or chapters are lined up one after another.
- The positions load after the page, in a separate request per work, one after another, and on the dashboard and in the library only for visible posters. They are only reloaded if the progress has changed. Until then, and if something fails, the normally filled bar is shown.
- You can switch this off under "Account" → "Appearance" → "Progress bars" (`users.progress_positions`). The calculation is then skipped as well.

### Preparing for an episode

Before you watch, the episode page shows what percentage of the spoken words you already understand, and the 20 words that help most in this episode (`backend/src/vocabulary/comprehension.ts`).

- Unlike with learning progress, every repetition of a word counts. A word counts as understood if you marked it by hand with "Learned", or as soon as it is past the learning steps in the trainer, not only after 90 days. Even when learning by forms, one form is enough: if you know 食べる, you understand 食べました.
- Particles, names from JMnedict, ignored words and words without a meaning don't count.
- The 20 words are the most frequent ones in the episode that you don't understand yet; in a tie, those that are also common elsewhere come first. "Know it" marks one as known, and the next one moves up.
- "Learn these words" only asks for these words, the most important first. The daily limit applies as usual, and they join the rest of the trainer with your first answer.

### What's next?

"What’s next?" in the library sorts shows, movies and books by how much you already understand, easiest first (`backend/src/vocabulary/up-next.ts`). "Episodes" shows the same order for individual episodes and chapters.

- Counting works as on the episode page. For a show, all episodes count together, and the easiest one is shown below.
- The values of all episodes come from a single query, and only when someone opens the page or switches the learning mode there. Nothing extra is stored.
- Titles without learnable words are missing from the list.

### Statistics

"Statistics" in the header shows your streak of learning days, the reviews per day (30 or 90 days) and what is due in the next 14 days. The current streak is also shown on the home page under "Today".

- A learning day counts from one answered card and starts at 4 a.m. local time. If you haven't learned yet today, the streak lasts until the end of the day.
- The streak and reviews count both learning modes together, retroactively too, because every rating is in `review_logs`. The forecast applies to the learning mode you have set.
- In the forecast, overdue cards count as today. New words are not included, and each card only appears with its next due date.

Under "Server settings" → "Statistics", admins see the same reviews across all users, plus how many of them are currently learning, how many words and titles there are, and how much of the JLPT lists occurs in the media (`backend/src/stats/server-stats.ts`). A word counts as learned there as soon as any user has learned it, in either learning mode.

### JLPT

Every vocabulary item gets its JLPT level (N5 to N1), if known, as a badge: in the vocabulary list, in the side panel and on the flashcard. For each level, the overview shows how many words of the list are learned, how many are in progress and how many occur in your own media. Clicking N5 to N1 opens the word list of that level with all words that occur in your own media. "▶ Scene" plays a different place with the word there at each click, provided Jellyfin is connected.

"Learn" next to a level starts a separate learning mode: it only asks for words of this level that occur in any imported show, even if you aren't learning it with "+ Study". If possible, the example sentence comes from an episode with video. This mode shows scenes from all titles your account has access to, including those without "+ Study"; titles you are learning take priority. "Learn all" takes all levels, N5 first. When learning by forms, only one form of each word comes up. The daily limit is shared with the rest of the trainer. Words you have answered then belong to the trainer and are reviewed there too, the others don't.

The lists are by Jonathan Waller (tanos.co.uk), as prepared by [stephenmk/yomitan-jlpt-vocab](https://github.com/stephenmk/yomitan-jlpt-vocab) with JMdict IDs, licensed under CC BY-SA 4.0 (see `backend/resources/README.md`). Words are matched by JMdict ID, otherwise by spelling and reading. There have been no official JLPT lists since 2010, so the levels are a good approximation.

### Kanji

The kanji of a word appear as buttons on the back of the flashcard, when you look up a word in a sentence and in the side panel of every word list. Clicking one opens the kanji on top of the page, and the flashcard stays open. This is only available when learning Japanese.

- You see meanings, on and kun readings, stroke count, school grade and the stroke order: written once, and stroke by stroke below.
- Below that are all your own words with this kanji, from the visible media, your own lists and the trainer, those already learned first. From there you can go on to the other kanji of a word.
- Meanings and readings come from [KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project) (EDRDG, CC BY-SA 4.0). It has no German meanings, so they appear in English. "As a word" shows what the kanji means as a word on its own, according to JMdict and in German where possible.
- The server downloads KANJIDIC2 together with JMdict, also when updating under "Server settings" → "Dictionary". If the dictionary is already there, the server fetches it at the next start. Without internet access: put `kanjidic2-all-*.json` into `data/jmdict/`.
- The stroke order comes from [KanjiVG](https://kanjivg.tagaini.net) (Ulrich Apel, CC BY-SA 3.0) and ships with the app (`backend/resources/README.md`).

### Custom vocabulary lists

Under "Account" → "Vocabulary lists", each user can create their own lists, for example for an anime. You add words by typing them, or by pressing "+ Add to list" in an episode or JLPT level. "+ Add all to list" adds all words currently shown. Typed forms become the base form (食べました → 食べる), while expressions made of several words stay whole (影分身の術). The app finds no example sentences for such expressions, because subtitles are split into single words.

Reading, meanings and a note can be changed per list. This only applies there; the shared dictionary stays as it is. With a meaning of your own, you can also learn words that are in no dictionary. "Learn this list" only asks for the words of the list, new ones in the list's order, including those that occur in no imported episode. Notes appear on the back of the card. If a list is deleted, your progress is kept.

"Export" downloads the list as `.watchabulary.json`, and "Import list" creates a new list from such a file. It contains words, readings, meanings, notes and the episode a word comes from, but no subtitle sentences, no videos and no learning progress. The recipient's app takes sentences and scenes from the recipient's own episodes. Written by hand, this is enough:

```json
{ "format": "watchabulary-list", "version": 1, "name": "Naruto", "words": [{ "word": "影分身の術", "meanings": ["Shadow Clone Technique"] }] }
```

A list holds at most 5000 words. The progress backup under "Account" includes all your own lists. Words whose meaning is only in a list are missing from the Anki export.

### Images (Jellyfin or TMDB)

- Episodes and movies imported from Jellyfin take their images directly from Jellyfin: show poster, background, season posters and episode image. They go through the Watchabulary server, and the Jellyfin key stays there.
- For uploaded subtitles, the server gets the images from [TMDB](https://www.themoviedb.org/) if `TMDB_API_KEY` is set: searched by title, including season posters and episode images. If the search found the wrong result, you can enter the TMDB ID on the show's page ("Load images from TMDB").
- Without an image, there is a colored placeholder with the title.

## Appearance

Under "Account" → "Appearance", each user chooses light, dark, same as the device (default) or their own colors: a ready-made style such as "Sakura", or their own background and accent. `frontend/src/theme.ts` derives cards, lines and text from these and ensures readable contrast. The colors of the learning stages (blue, yellow, orange) stay the same in every style.

All colors are CSS variables at the top of `frontend/src/style.css`, once for light and once for dark. New views only use these variables, e.g. `--surface` for surfaces, `--accent-text` for colored text and `--on-accent` for text on the accent color.

## Tokenizer

[Lindera](https://github.com/lindera/lindera) splits the text into words, using the embedded UniDic dictionary (`lindera-wasm-unidic-nodejs`).
For each word, UniDic provides the base form, reading and conjugation form, recognizes many proper names and runs without external services.
Readings are set in this order: UniDic (matching the context), JMdict, furigana from the subtitle. The "Furigana" switch in the trainer shows readings above all kanji, including in the sentence and before the answer. Without it, only the reading of the word appears, and only with the answer.

English is split by [winkNLP](https://winkjs.org/wink-nlp/) with the `wink-eng-lite-web-model` model, also without external services. Contractions such as "don't" and "we're" are expanded; auxiliary verbs, articles and pronouns don't count as vocabulary, just like Japanese particles.

## Setup

Requirement: Node.js 24 or later (ts-fsrs 6 needs it).

```bash
npm install
npm run db:migrate -w backend
```

### Dictionaries (JMdict and WikDict)

Meanings and readings come from JMdict, JMnedict (names) and KANJIDIC2 (kanji), as prepared by [jmdict-simplified](https://github.com/scriptin/jmdict-simplified). The server downloads them automatically (about 40 MB from GitHub) as soon as someone chooses Japanese as the language to learn. If that fails, for example without internet access, an admin can do it later under "Server settings" → "Dictionary". Words that were already imported then get their meaning too.

For English, the German meanings come from [WikDict](https://www.wikdict.com/) (from Wiktionary, CC BY-SA 4.0). The server downloads the file (about 23 MB from `download.wikdict.com`) as soon as someone chooses English. To add it by hand, put it into `data/wikdict/` as `en-de.sqlite3`.

When you learn individual Japanese forms, the meaning is inflected to match: してくれません means "won't do (for me)", not "to do". This follows fixed rules based on the grammar of the form (`backend/src/vocabulary/form-meaning.ts`), without a translation service. German meanings are inflected too (`backend/src/vocabulary/german-form-meaning.ts`): 食べなかった means "hat nicht gegessen", not "essen". Meanings that are not a verb or adjective, such as whole phrases, stay as they are.

With an API key from [DeepL](https://www.deepl.com/en/pro#api) (free with a limited number of characters, "Server settings" → "Connections" → "Translation"), the flashcard also shows a translation of the example sentence and what the word means in exactly this sentence. For this, DeepL translates the whole sentence with the word marked, so both come from the same translation. If DeepL marks the translation of a different word in the sentence, the card leaves out what the word means there. Matching dictionary meanings are marked "fits here". If none fits, a note says so, although the comparison doesn't recognize synonyms and needs a meaning in your own language. If the word means different things in several sentences, the card groups the sentences already translated by meaning and shows one sentence for each of the two most common meanings instead of the other example sentences. The neighboring lines are sent along as context. Translation only happens when a card appears or you click a word in the sentence, and everything is translated only once (table `line_translations`). Next to the key you see the current usage with the limit of your plan and, for paid plans, also the limit of the key and the end of the billing period, as far as DeepL reports them.

Words without a meaning can't be learned and don't count towards progress. With DeepL, "Translate" under "Server settings" → "Words" suggests meanings from up to three different sentences, with identical ones merged, and shows these sentences translated. These translations are stored too and only cost once.

If the dictionary doesn't know a newly imported word, the server translates it itself in the background, once on its own and once in the sentence. If both mean the same, the meaning is saved, otherwise the word ends up under "Needs attention". "Process all words again" on the same page looks up all words of the language in the dictionary again and has the rest checked in the same way. Before you start, it shows how many characters this will cost at most with DeepL. Progress and manual changes are kept, and nothing already translated is paid for twice. Each request to DeepL contains 50 words and 50 sentences, without neighboring lines. The server remembers what is still open: if DeepL is overloaded or the quota is used up, it continues automatically later, even after a restart. "▶ Scene" plays a place where the word occurs, a different one each time (only with a linked Jellyfin video).

You can also do it by hand:
Put the file `jmdict-all-*.json` (which also contains German meanings) into `data/jmdict/`.
At the next start, an index is built from it under `data/jmdict/db`.

Optional, but very useful for anime: also put `jmnedict-all-*.json` (name dictionary) from the same release into `data/jmdict/`.
Names of characters and places then get a reading and an explanation too (e.g. 目暮 → めぐれ, "Megure (surname)").
JMnedict is only consulted if JMdict doesn't know a noun.

The newest matching file in the folder is found automatically, so an update needs no configuration.

Paths and the database can be adjusted with environment variables:

| Variable | Default |
| --- | --- |
| `DATA_DIR` | `data/` |
| `DATABASE_PATH` | `$DATA_DIR/watchabulary.db` |
| `DATABASE_URL` | empty. With `postgres://…`, everything runs on Postgres instead of SQLite |
| `JMDICT_JSON_PATH` | newest `$DATA_DIR/jmdict/jmdict-all-*.json` |
| `JMDICT_DB_PATH` | `$DATA_DIR/jmdict/db` |
| `JMNEDICT_JSON_PATH` | newest `$DATA_DIR/jmdict/jmnedict-*.json` |
| `JMNEDICT_DB_PATH` | `$DATA_DIR/jmdict/jmnedict-db` |
| `WIKDICT_PATH` | `$DATA_DIR/wikdict/en-de.sqlite3` |
| `MEANING_LANGUAGES` | `eng,ger` |

### Wrongly detected words

The text analysis sometimes splits words in the wrong place: あちっ becomes あ and the verb ちう. Under "Server settings" → "Words" → "Edit", an admin can correct this in any word, not only under "Needs attention":

- "+" and "−" add or remove letters before or after it (whole words in English). You can also type the word freely. Reading, part of speech and meaning come from the dictionary if possible.
- Below are all the places where the word occurs. Those with the same letters are preselected. Anything you deselect stays with the current word. This also lets you split an entry that actually contains two words.
- If the right word already exists, the places are added to it. The progress moves over once the wrong word no longer occurs anywhere. Anyone who has learned both keeps the newer state and all ratings.
- "Also correct this in later imports" remembers the correction (`word_corrections`) for new episodes and replaced subtitles.

On the back of a flashcard, any user can report a word with "Report" and choose what is wrong (word, translation, reading or something else), with an optional note. It then stays at the very top under "Needs attention" until an admin changes it, removes it or closes the report with "Dismiss report".

### Exporting and importing words

Under "Server settings" → "Words" → "Export and import words", an admin downloads all words with their meanings, places and sentences as a file (`backend/src/vocabulary/word-export.ts`), or only those from one show, season, episode, movie or book. Such a file contains only the sentences from there. Accounts and learning progress are not included. The import (`word-import.ts`) first shows what would change and saves only after confirmation. It takes two kinds of files, packed or unpacked:

- **An export.** Readings, meanings and removed words go back to the state in the file. Words that don't exist on the server are skipped.
- **Corrections** (`"format": "watchabulary-corrections"`), with only the changes:

```json
{
  "format": "watchabulary-corrections",
  "version": 1,
  "language": "ja",
  "native": "de",
  "corrections": [
    { "lemma": { "baseForm": "犬", "pos": "NOUN" }, "action": "meanings", "meanings": ["Hund"], "previous": ["Spion"], "note": "The animal in every sentence" },
    { "lemma": { "baseForm": "あはは", "pos": "INTJ" }, "action": "remove" },
    {
      "lemma": { "baseForm": "橋", "pos": "NOUN" },
      "action": "reassign",
      "target": { "baseForm": "箸", "pos": "NOUN", "reading": "はし", "meanings": ["Essstäbchen"] },
      "before": 0,
      "after": 0,
      "places": [{ "text": "はしで食べる", "positionStart": 0, "positionEnd": 2 }]
    }
  ]
}
```

`meanings` replaces the meanings in the language `native`; the other languages stay, and so does the reading if `reading` is missing. With `previous` (the meanings the correction is based on), words changed in the meantime are skipped. `reassign` moves places to another word, like the correction by hand; `before` and `after` are the letters added on either side. Words are found by language, base form and part of speech, places by sentence and position. Learning progress is always kept.

Words waiting for an AI (see below) count as checked once corrections that name them are applied, even if nothing changes anymore. A file can also list words that were checked and are right: `"checked": [{ "baseForm": "猫", "pos": "NOUN" }]`. From an export, only the words it changes count. Words without a meaning in the language `native` keep waiting.

### Checking words with an AI

With "Hold back new words after an import" (at the top of "Server settings" → "Import"), words that did not exist on the server before wait for an AI instead of going to DeepL (`backend/src/vocabulary/ai-words.ts`). This applies to every import, including automatic ones. The words already have their meaning from the dictionary and can be learned in the meantime.

1. Download the waiting words. The text file contains instructions for the AI (`ai-prompt.ts`) and, per word, the dictionary meanings and up to three sentences. For a chat, use about 100 words per file. You can also choose one show, season, episode, movie or book. Its words may then still come with sentences from other titles, because a meaning applies everywhere.
2. Give the file to any AI and paste its answer, or choose it as a file.
3. Check the preview and apply it.

The answer has one JSON object per line: `{"id":1,"word":"犬","meanings":["Hund"]}`, `"ok":true` if the dictionary is right, `"remove":true` for what isn't a word, or `"fix"` for wrongly split words. The server only accepts words that are waiting and whose `id` and `word` match. Everything else on the server stays as it is. Words the AI left out keep waiting. A corrected split also applies to all places with the same letters and to later imports (`word_corrections`).

"Check words that are already there" adds existing words of a show, season, episode, movie or book (or all of them) to the waiting words. Nothing changes for them until you apply an answer, and they wait without a time limit. The server remembers which words an AI has checked, per language of the meanings, and leaves them out next time. With "Only add missing meanings", only words without a meaning in your own language are added. If one gets a meaning in the meantime, it stops waiting and no answer changes it anymore.

"Mark words as checked" is for words that were checked elsewhere, for example those a file with corrections doesn't name because they were right. It applies to the selected title, season or episode. DeepL then translates new words that have no meaning at all.

If no answer for new words comes within 7 days of the last import, or with "Process them without an AI now", the words are processed as usual: DeepL translates those without a meaning.

### SQLite or Postgres

By default, everything is stored in a SQLite file. With `DATABASE_URL=postgres://user:password@host:5432/watchabulary`, Watchabulary uses Postgres and creates the tables itself at startup. The password can also be set in `PGPASSWORD`, so that special characters cause no trouble. The dictionary and the auth secret stay in `DATA_DIR`.

To move existing data (stop the app first, the Postgres database must be empty, the SQLite file is left in place):

```bash
DATABASE_URL=postgres://… npm run db:copy-to-postgres
```

The code has only one schema (`backend/src/db/schema.ts`) and one version of each query. Custom SQL must run on both databases: query booleans without `= 1`, count with `count(*) FILTER (WHERE …)`, and put names with capital letters in quotation marks. A schema change needs two migrations: `npm run db:generate -w backend` for SQLite, and one written by hand in `backend/drizzle-postgres`, including an entry in `meta/_journal.json`, for Postgres. `test/database.test.ts` checks that both match the schema.

## Importing subtitles

SRT, WebVTT and ASS/SSA (the usual format in anime MKVs) are supported. The format is detected from the content.
For Japanese, lines without Japanese script (e.g. romaji or translations) are skipped; for English, lines in other scripts.

```bash
npm run import -w backend -- /path/to/file.ass --title "Detective Conan" --season 1 --episode 1
```

Embedded tracks can be extracted from an MKV with ffmpeg, for example (`ffmpeg -i episode.mkv -map 0:s:0 episode.ass`).
Later, Watchabulary fetches them directly through the Jellyfin API.

Options: `--language ja|en` (default `ja`), `--type anime|series|movie`, `--unit-title "..."`, `--replace` (import the episode again), `--no-dictionary` (without a dictionary).
The import runs in a transaction: if it fails, the database stays unchanged.

## Libraries

Titles are sorted into libraries. At first there are four: Anime, Series, Movies and Books. Under "Server settings" → "Libraries", admins create, rename and delete libraries and move titles between them, one at a time or several at once ("Move titles"). When a library is deleted, its titles move to another one.

- Every import asks for the library: from Jellyfin (separately for series and movies), from a subtitle file, and for books. The command line uses the library that belongs to `--type`.
- The choice applies to new titles. New episodes of an existing title, including automatic imports, always go where the title is.
- Who sees which library is set per user (see [Access per user](#access-per-user)). Moving a title changes at once who sees it.

A library (`media.library_id`) is independent of what a title is (`media.type`: `anime`, `series`, `movie`, `book`). `libraries.type` only says which type a library is suggested for when importing.

## Importing books

Books are a media type of their own alongside shows and movies. Admins import them under "Server settings" → "Import", as a file or from BookOrbit. Title, author, cover and chapters come from the file.

- You can learn a book as a whole or chapter by chapter, with "+ Study" as for shows. In place of the video, the flashcard shows the sentence from the book, with the book, chapter and sentence number below.
- EPUB, KEPUB, MOBI, AZW and AZW3 up to 100 MB are supported. The format is detected from the content. The import rejects files with copy protection (DRM).
- EPUB and AZW3 work best. Old MOBI files (MOBI 6) have no furigana; the reading is in the middle of the sentence there (図書館としょかん) and interferes with word detection.
- Chapters come from the table of contents, otherwise from the headings. Very short sections such as a title page become part of the next chapter. Sentences without Japanese script are dropped.
- If a book is imported again, the app asks whether to replace it. Learned words are kept, and so is the selection of individual chapters (by number).
- Books are deleted under "Server settings" → "Libraries".

In the database, a book is a work (`media.type` = `book`), a chapter is an episode (`media_units.type` = `chapter`) and a sentence is a subtitle line. There are no times; `start_time` and `end_time` contain the number of the sentence.

### BookOrbit

With [BookOrbit](https://github.com/bookorbit/bookorbit), you can take books directly from your own collection:

1. In BookOrbit, create a key under "API keys" in your own settings. "Read only" is enough as access, but "Download books" must be ticked under "Extra permissions", even for admins. The BookOrbit account itself needs the "Create API keys" and "Download books" permissions for this.
2. In Watchabulary, enter the address and key under "Server settings" → "Connections" → "Media". The Watchabulary server itself must be able to reach BookOrbit, including from inside the container.
3. "Import from BookOrbit" with a search then appears under "Server settings" → "Import". If a book has several files, Watchabulary takes EPUB first, then AZW3, then MOBI.

Keys expire in BookOrbit (after 90 days by default). When that happens, create a new one there and enter it in Watchabulary.

## Running the app

### With Docker

```bash
docker compose up -d --build     # app at http://localhost:3000
docker compose logs -f           # server messages
```

The database, dictionary and auth secret are in the `data` volume and survive an update. Settings come from `.env` (template: `.env.example`), where all environment variables from this guide work.

With Postgres in a second container: set a `POSTGRES_PASSWORD` in `.env`, then

```bash
docker compose -f compose.yaml -f compose.postgres.yaml up -d --build
```

Instead of the Docker volumes, you can use your own folders, always with the full path and a separate folder for each:

```bash
DATA_PATH=/mnt/docker/watchabulary/data          # dictionary, auth secret and SQLite database
POSTGRES_PATH=/mnt/docker/watchabulary/postgres  # Postgres database
```

Docker creates missing folders, and the container sets the permissions at startup. Existing data is not moved when you switch.

For an existing Postgres server, `compose.yaml` with `DATABASE_URL` in `.env` is enough.

Without `--build`, Docker uses the prebuilt image `ghcr.io/tsamsiyu1/watchabulary` (for x86-64), which GitHub builds on every push to `main` (`.github/workflows/image.yml`). Every pull request also builds the image as a test, without publishing it (`.github/workflows/image-check.yml`). To update: `docker compose pull`, then `docker compose up -d`. The running version is shown at the bottom left under "Server settings", including the commit in the prebuilt image. The number comes from `package.json`.

In Portainer: new stack from the Git repository, compose path `compose.yaml`, additional path `compose.postgres.yaml`, `POSTGRES_PASSWORD` as an environment variable. `DATA_PATH`, `POSTGRES_PATH`, `WATCHABULARY_PORT`, `DATABASE_URL`, `BASE_URL`, `SECURE_COOKIES`, `TRUSTED_ORIGINS` and `PASSWORD_LOGIN` also work there; the admin sets everything else in the app.

To bring along data from the `data` folder of the development environment (stop the app first, before the container's first start):

```bash
docker compose build
docker compose run --rm --entrypoint sh -v ./data:/import:ro watchabulary -c 'cp -r /import/. /data'
```

Then move from SQLite to Postgres:

```bash
docker compose -f compose.yaml -f compose.postgres.yaml run --rm watchabulary npm run db:copy-to-postgres
```

### Without Docker

Development (the frontend forwards `/api` to the backend):

```bash
npm run dev            # both together, app at http://localhost:5173

# or separately in two terminals
npm run dev:backend    # http://localhost:3000
npm run dev:frontend   # http://localhost:5173
```

Production: build the frontend, then the backend serves everything on one port.

```bash
npm run build
npm start              # http://localhost:3000 (PORT, HOST configurable)
```

### Accounts and Jellyfin

On the first start, the app leads to a setup page where the admin account is created. The server then downloads the dictionary in the background. This also works with `ALLOW_REGISTRATION=false`. In existing installations, the oldest account becomes the administrator.

Only admins can import subtitles and books and change the shared library (delete episodes, reload images, link videos). Under "Server settings" → "Words", they correct words including reading and meaning, see the words without a meaning and remove unusable ones (reversible, also applies to later imports). Under "Server settings" (gear icon at the top right, `/settings`), they manage users (create, reset password, admin rights, delete) and configure registration, Jellyfin, BookOrbit, Jimaku, OpenSubtitles, TMDB and DeepL. Changes take effect immediately. If an environment variable is set (`ALLOW_REGISTRATION`, `JELLYFIN_URL`, `JELLYFIN_API_KEY`, `TMDB_API_KEY`, `TMDB_LANGUAGE`, `JIMAKU_API_KEY`, `OPENSUBTITLES_…`, `DEEPL_API_KEY`, `BOOKORBIT_URL`, `BOOKORBIT_API_KEY`, `OIDC_…`, `BASE_URL`), it takes precedence and the setting is locked in the app.

Every user needs an account. Sign-in is handled by [Better Auth](https://www.better-auth.com) (`backend/src/auth`). The default is a local account with username and password (session via HttpOnly cookie, valid for 30 days, limited sign-in attempts).
Subtitles and words are shared by everyone, while progress and learning mode belong to each user.

#### Access per user

Under "Server settings" → "Users" → "Accounts", each account has a row. "Edit" shows the last sign-in, how the account signs in (password, OIDC, Jellyfin) and what it may see. Access can be restricted per account, and all restrictions apply at the same time:

- **Libraries**: all or only certain ones. This means the [libraries in Watchabulary](#libraries), not those in Jellyfin. An account with only certain libraries does not see one you add later until you allow it.
- **Age rating**: only titles up to a certain age. Titles without a rating are then hidden unless you explicitly allow them.
- **Individual titles**: "Always" or "Never" takes precedence over library and age rating. To allow only certain shows, switch off all libraries and set these shows to "Always".

Two permissions are set per account in the same place. The server checks them on every request, and admins always have both:

- **Watch whole episodes and movies**: off at first. Without it, only the scenes for the subtitle lines play.
- **Export to Anki with sound and images**: on at first. The export without them is open to everyone.

Admins always see everything. The server checks the permissions: a hidden title is also missing from example sentences, scenes, images, numbers and new cards (`backend/src/users/access.ts`; new queries on media need `isVisible`). Cards already started stay in the trainer, just without sentences from that title. If it is allowed again, its new words come back too.

What new accounts start with is set under "Users" → "New users", whether they are created through registration, OIDC, Jellyfin or by an admin. This doesn't change existing accounts.

Age ratings come from Jellyfin on import, otherwise from TMDB (first those of the country in `TMDB_LANGUAGE`, then Germany and the USA). Under "Age ratings", an admin can load them for titles already imported and change them by hand. There is no source for books.

Optionally, you can connect a Jellyfin server (`JELLYFIN_URL`). An admin enters the address and an API key for it under "Server settings" → "Connections" → "Media". The key is created in the Jellyfin dashboard under "API Keys". Imports, images and scenes for all users go through it. It is valid until you delete it in Jellyfin, even for several installations at once, and sees all libraries. A sign-in with a Jellyfin account from an earlier version stays valid until a key is entered. Users without admin rights can only play the short scenes for the subtitle lines: the server only hands out the video segments that contain the scene (a few seconds more than the sentence). At first, only admins can watch whole episodes. Everyone else needs the permission "Watch whole episodes and movies" on their account (see [Access per user](#access-per-user)) and only gets titles they have access to. Users have no access to other videos in Jellyfin.

Jellyfin only has to be reachable by the Watchabulary server, not by the browser. Anyone with a Jellyfin account can also use it to sign in to Watchabulary (an account is created the first time).

Without `JELLYFIN_URL`, there are only local accounts. If you have been using the app without an account so far: the first registered account takes over the existing progress.

#### Signing in with your own OIDC provider (Authentik, Keycloak, Authelia …)

Set it up under "Server settings" → "Connections" → "Sign-in", in addition to signing in with a password. In Authentik:

1. Create an application with an OAuth2/OpenID provider, client type "Confidential".
2. As the redirect URI (Strict), enter the address Watchabulary shows on the page, e.g. `https://watchabulary.example.org/api/auth/callback/oidc`.
3. Select a signing key. Without one, Watchabulary rejects the provider.
4. Enter the client ID, client secret and the "OpenID Configuration URL" (or the issuer) in Watchabulary.

The Watchabulary server itself must be able to reach the provider, including from inside the container. Signing in only works through the configured Watchabulary address. The client ID and secret are sent to the token endpoint in the form (`client_secret_post`), which Authelia, for example, has to allow explicitly.

The first sign-in creates an account, even if registration is closed (can be switched off). If an account with the same username (`preferred_username`) already exists, it is linked and keeps its progress and admin rights. Users should therefore not be able to change their username at the provider themselves. The email address doesn't matter. If the name is different, you can link the account under "Account". After the first sign-in, the provider's identifier counts, no longer the name.

`PASSWORD_LOGIN=false` switches off signing in with a password and with Jellyfin, as well as registration. This only takes effect once an OIDC provider is set up. If the provider goes down, remove the variable and restart.

#### Episodes from Jellyfin and scenes for every vocabulary item

Importing is done under "Server settings" → "Import" (admins only). If a Jellyfin key is set, "Import from Jellyfin" is available there: search for a show or movie, then import individual episodes or all new episodes of a show. Jellyfin takes the Japanese subtitle track directly from the MKV (or from an external file). Image subtitles (PGS, VobSub) don't work; text subtitles (ASS, SRT) are required.

Separate subtitle files (e.g. `Episode.ja.srt` next to the video) work the same way as soon as Jellyfin assigns them to the episode. Tracks without a language tag are imported if they contain Japanese.

If an episode or movie has no Japanese text subtitles, "Search subtitles" appears after the import attempt. You choose the source there, and only that one is searched:

- **Jellyfin**: all tracks Jellyfin knows for the episode, and the search through Jellyfin's subtitle plugins. 
- **OpenSubtitles**: OpenSubtitles.com, with a free API key. An account is optional and raises the daily download limit.
- **Jimaku**: [jimaku.cc](https://jimaku.cc), Japanese subtitles mainly for anime, with a free API key.

The keys are set under "Server settings" → "Connections" → "Subtitles".

When a new episode is added in Jellyfin to a show that is already in Watchabulary, the server imports it automatically (`backend/src/import/auto-import.ts`). An admin configures this under "Import" → "New episodes": only with subtitles Jellyfin has for the episode (default), also with subtitles from the internet, or off.

- Below that, each show has a checkbox. "All series, also ones added later" includes all of them, future ones too. Without it, the import only applies to the shows ticked individually.
- The server checks every 15 minutes, or immediately with "Check now". The first time, it only notes which episodes of a show already exist. Older ones still have to be imported by hand. The same applies to anything added while the import is off or the show isn't ticked.
- If subtitles are missing, the episode is listed under "Waiting for subtitles". The next attempt follows after an hour, then less and less often, at most once a day, and after 30 days there are no more.
- From the internet, only matches by the show's IDs (TMDB, IMDb, AniList) count, nothing machine-translated, and at most two downloads per attempt. Jimaku doesn't give the season, so it is only asked for the first one.
- Deleted episodes don't come back. Shows from uploaded subtitles are only included once an episode of them has been imported from Jellyfin.
- If a tenth or less of the DeepL quota is left, the episode is still imported, but its words without a dictionary entry wait until more is available.

Under "Server settings" → "Libraries", click a title: its imported subtitles can be replaced (through the same search or a file) or deleted. Progress belongs to the words and is kept. The chosen subtitle is only imported into Watchabulary; nothing changes in the Jellyfin library.

Imported episodes are linked to the video. You then get

- ▶ at every occurrence in the vocabulary list: plays the scene (stops after the sentence, "Keep watching" continues for admins),
- in the trainer, the scene for the example sentence right on the card (a click on the picture or the S key plays it again, the right edge of the picture or the O key switches to another scene with the same word, along with its sentence, if there is one, and the icon at the top right enlarges it). Four switches behind the gear at the top determine how: "Autoplay" starts it automatically, "Video" shows the picture, "Audio only" plays just the sound, and "Listening" is the listening mode: only the sound plays first, and the word and sentence appear with the answer. As a hint, the H key shows the sentence with a gap. Videos only come from episodes and movies you are learning with "+ Study" (exception: "Learn" at a JLPT level); sentences from other episodes appear without video. Cards without video show the text as usual. The switches apply per device. Everyone can set how large the video on the card is (small or full width) under "Account". Videos including sound can also be switched off per device there ("Videos": "Not on mobile data" or "Never"). Only Chrome and related browsers on Android can detect mobile data; on the iPhone and in Firefox, "Never" remains. Only the scene is loaded, not the episode in advance. The next card's scene already loads in the background,
- for admins, "▶ Watch episode" on the episode page.

The video is streamed as HLS through the Watchabulary server (`/api/jellyfin/playback/...`); Jellyfin converts it to H.264/AAC and uses the Japanese audio track. The Jellyfin key stays on the server.

#### Watching whole episodes

"▶ Watch episode" or "▶ Watch movie" on the episode page opens the player (`frontend/src/views/WatchView.vue`, `frontend/src/watching.ts`).

- You can click every word in the subtitle. The video pauses and shows the meaning, "+ Learn" adds the word to the trainer, and "Know it" marks it as learned. Both can be undone right away. When you close the word, the video continues.
- Keys: the space bar pauses, ← and → jump 5 seconds, A and D go to the previous and next line, S hides subtitles, M mutes, F is full screen.
- The player remembers where you stopped, per device. You can lower the quality per device, but never raise it above the admin's setting. "Auto" uses at most 720p on phones.
- Videos switched off under "Account" are switched off here too.
- The server checks access rights for every video segment. If a title is blocked, playback already in progress ends too.

Under "Server settings" → "Connections" → "Media" → "Videos", an admin sets for everyone the quality in which videos play (480p, 720p, 1080p or original resolution, default 1080p) and how many seconds a scene runs before and after the sentence (0 to 10 each, default 2). It never goes beyond the start or end of the video.

| Variable | Default | Meaning |
| --- | --- | --- |
| `JELLYFIN_URL` | empty | e.g. `https://jellyfin.example.org` |
| `JELLYFIN_API_KEY` | empty | API key from the Jellyfin dashboard |
| `ALLOW_REGISTRATION` | `true` | `false` prevents new accounts (Jellyfin sign-in still works) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | empty | Optional: sign-in via OpenID Connect |
| `OIDC_NAME` | `Single sign-on` | Label on the sign-in page, e.g. `Authentik` |
| `OIDC_ALLOW_SIGN_UP` | `true` | `false`: only users with an existing account can sign in via OIDC |
| `PASSWORD_LOGIN` | `true` | `false`: sign-in only via OIDC, once a provider is set up |
| `SECURE_COOKIES` | `false` | `true` behind HTTPS (reverse proxy) |
| `BETTER_AUTH_SECRET` | generated | Secret for the sessions. If not set, it is generated at the first start and stored in `DATA_DIR/auth-secret` |
| `BASE_URL` | from the request | Public address, e.g. `https://watchabulary.example.org`. Signing in also works without it, as long as the site is opened directly or through a reverse proxy |
| `TRUSTED_ORIGINS` | empty | Additional allowed addresses for sign-in requests, comma-separated |
| `TMDB_API_KEY` | empty | Optional: TMDB API key (v3) or read token (v4) for posters and episode images |
| `TMDB_LANGUAGE` | `en-US` | Language for TMDB search and images |
| `DEEPL_API_KEY` | empty | Optional: DeepL API key for translated example sentences |
| `JIMAKU_API_KEY` | empty | Optional: jimaku.cc API key for the subtitle search |
| `OPENSUBTITLES_API_KEY` | empty | Optional: opensubtitles.com API key for the subtitle search |
| `OPENSUBTITLES_USERNAME`, `OPENSUBTITLES_PASSWORD` | empty | Optional: account for a higher download limit |

### Numbers for other programs (API token)

Under "Account" → "API access", each user can switch on a personal token (default: off), generate a new one or switch it off again. Other programs use it to query the account's current numbers:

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

- `due` and `words` apply to the learning language you have set, `today`, `streak` and `total` to all languages. `due.total` is the number in the app's header. The day starts at 4 a.m. in the time zone of the browser the token was generated with.
- The token only allows this one query. It belongs in the header, not in the address. The app shows it only once, and the server only stores a hash.

In Home Assistant (`configuration.yaml`), with the token in `secrets.yaml`, preceded by `Bearer `:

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

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/media` | Shows/movies with episodes and learning progress (`progress`) |
| `GET` | `/api/up-next` | Shows, movies and books with their episodes, sorted by the share you already understand |
| `GET` | `/api/media/:id` | A show or movie with episodes, images (`artwork`) and progress |
| `GET` | `/api/media/:id/positions`, `/api/media-units/:id/positions` | Where the words of each learning stage are in the work and its episodes, or in one episode |
| `POST` | `/api/media/:id/artwork` | Load or reload images from TMDB, optionally `{ "tmdbId": 123, "type": "tv" }` |
| `GET` | `/api/progress` | Overall progress across all imported vocabulary |
| `GET` | `/api/stats?timeZone=` | Streak of learning days, reviews per day and forecast, `timeZone` e.g. `Europe/Berlin` |
| `GET` | `/api/jlpt` | JLPT overview per level (list, in media, learned, reviewed, selected) |
| `GET` | `/api/jlpt/:level/vocabulary` | Words of a level (`1` to `5`) that occur in the media |
| `GET` | `/api/kanji/:character` | A kanji with meanings, readings, strokes (SVG paths) and your own words containing it |
| `GET` | `/api/words/:id/places` | Sentences with a word (base form) from all media, at most 50 |
| `GET` | `/api/words/:id/scene?previous=` | Random video scene with the word, if possible not `previous` again |
| `GET` | `/api/features` | Which services are set up (`tmdb`, `jellyfin`) |
| `POST` | `/api/import` | Upload subtitles (multipart: `file`, `title`, `season`, `episode`, `type`, `libraryId`, `replace`) |
| `GET` | `/api/media-units/:id` | Episode |
| `DELETE` | `/api/media-units/:id` | Delete an episode (admins only), and the show along with its last one |
| `PUT` | `/api/media-units/:id/subtitles` | Replace an episode's subtitles with a file (multipart: `file`, admins only) |
| `GET` | `/api/media-units/:id/vocabulary?mode=form\|lemma` | Vocabulary list (without `mode`: the user's setting) |
| `GET` | `/api/media-units/:id/comprehension` | Share of the spoken words you understand, and the 20 most useful words |
| `GET` | `/api/media-units/:id/vocabulary/:kind/:itemId/occurrences` | All occurrences of a vocabulary item with sentence and time |
| `GET` | `/api/subtitles/:id/context` | Subtitles ±5 seconds around a position |
| `PUT` | `/api/progress/:kind/:itemId` | Learning status (`new`, `learning`, `known` for "Learned" by hand, `ignored`) |
| `GET`/`PUT` | `/api/settings` | Learning mode (`form` or `lemma`), new cards per day (`newCardsPerDay`) |
| `GET` | `/api/v1/stats` | The account's current numbers, with an API token instead of signing in (see "Numbers for other programs") |
| `GET`, `POST`, `DELETE` | `/api/token` | Your own API token: get its status, generate it or a new one (`timeZone`), switch it off |
| `GET` | `/api/push` | Public key for push messages |
| `POST`, `PUT`, `DELETE` | `/api/push/device` | Get, switch on (`endpoint`, `keys`, `settings`, `timeZone`) or switch off the notifications on a device |
| `POST` | `/api/push/snooze` | "Remind me later" on a device (`endpoint`) |
| `POST` | `/api/push/test` | Test message to a device (`endpoint`) |
| `GET` | `/api/review/next?mediaUnitId=&mediaId=&season=&jlpt=&list=&prepare=&dayStart=` | Next card and counters (new, learning, review), optionally only for an episode, show or season (`season=none`: without a season) or JLPT level (`jlpt`: `1` to `5` or `all`). `prepare=true` with `mediaUnitId`: only the most useful words of the episode. `list`: only the words of a vocabulary list |
| `GET` | `/api/review/:progressId/scene?previous=` | The next video scene for the card's word after the subtitle line `previous`, in turn |
| `GET` | `/api/review/counts?mediaUnitId=&mediaId=&season=&jlpt=&list=&dayStart=` | Only the counters |
| `GET` | `/api/exam?mediaUnitId=&mediaId=&season=&jlpt=&list=&prepare=` | Exam on words past the learning steps: tasks with card, options and the right answer, empty with fewer than 5 words. `audio=true`: the device can play scenes, only then there are listening tasks (also for `/api/brush-up` and `/api/review/new-words`) |
| `POST` | `/api/exam/:progressId` | Save the result of a word in the exam (`passed`) |
| `GET` | `/api/brush-up?mediaUnitId=&mediaId=&season=&jlpt=&list=&prepare=` | Learned words to brush up, as the same tasks, those most likely forgotten first |
| `POST` | `/api/brush-up/:progressId` | Save the result of a word when brushing up (`passed`) |
| `POST` | `/api/review/:progressId` | Rate a card (`rating`: `again`, `hard`, `good`, `easy`) |
| `GET`, `POST` | `/api/lists` | List your own vocabulary lists with progress / create one (`name`, `description`, `author`) |
| `GET`, `PUT`, `DELETE` | `/api/lists/:id` | Read, change or delete a list with its words |
| `GET` | `/api/lists/:id/export` | List as a file |
| `POST` | `/api/lists/import` | Create a new list from the content of such a file |
| `POST` | `/api/lists/:id/words` | Type a word (`word`, optionally `reading`, `meanings`, `note`) or add words from the app (`kind`, `ids`, optionally `mediaUnitId`) |
| `PUT`, `DELETE` | `/api/lists/:id/words/:wordId` | Change reading, meanings and note in the list / remove the word |
| `GET` | `/api/backup` | Save your own learning progress as a file |
| `POST` | `/api/backup/restore?mode=merge\|replace` | Restore a backup (multipart: `file`) |
| `GET` | `/api/export/anki?words=all\|started&dayStart=` | The trainer's cards as an Anki deck (`.apkg`) |
| `POST` | `/api/export/anki/media` | Start the same export with audio and images: `words`, `dayStart`, `audio`, `image` |
| `GET` | `/api/export/anki/media` | Progress of your own export |
| `GET` | `/api/export/anki/media/file` | Finished file |
| `DELETE` | `/api/export/anki/media` | Cancel the export or delete the file |
| `GET` | `/api/subtitles/:id/words` | All words of a subtitle line with position, base form, reading and meanings in your own language |
| `GET` | `/api/subtitles/:id/translation?start=&end=` | Subtitle line and a word in it, translated by DeepL, with the matching meanings |
| `GET` | `/api/subtitles/:id/meanings?start=` | What the word there means in the sentences already translated, grouped by meaning |
| `PUT`, `DELETE` | `/api/media-units/:id/study` | Start or stop learning an episode |
| `PUT`, `DELETE` | `/api/media/:id/study?season=` | Start or stop learning a show, movie or season, including later episodes |
| `GET` | `/api/jellyfin/library?search=` | Shows and movies in Jellyfin |
| `GET` | `/api/jellyfin/series/:id/episodes` | Episodes of a show (with `mediaUnitId`, if imported) |
| `GET` | `/api/jellyfin/items/:id/sources` | Versions of an episode with subtitle track and Japanese audio track |
| `GET` | `/api/jellyfin/items/:id/subtitle-search?source=` | Search for Japanese subtitles, `source`: `jellyfin`, `opensubtitles` or `jimaku` (admins only) |
| `POST` | `/api/jellyfin/import` | Import subtitles from Jellyfin (`itemId`, `mediaSourceId`, `subtitleIndex` or `remoteSubtitleId`, `libraryId`, `replace`; with `mediaUnitId`, the subtitles of this episode are replaced) |
| `PUT` | `/api/media-units/:id/jellyfin` | Link an episode to a Jellyfin video or unlink it |
| `GET` | `/api/media-units/:id/lines` | All subtitle lines of an episode with readings |
| `POST` | `/api/media-units/:id/playback` | Prepare a whole episode for watching, `quality` is the device's upper limit |
| `POST` | `/api/jellyfin/scenes/:subtitleId` | Prepare the scene for a subtitle line |
| `GET` | `/api/jellyfin/playback/:id/scene.m3u8` | Video (HLS) of a prepared scene or episode, only its segments |
| `GET` | `/api/jellyfin/videos/:itemId/master.m3u8` | Video proxy (HLS) for whole episodes (admins only) |
| `DELETE` | `/api/jellyfin/playback/:id` | Playback finished, Jellyfin stops converting |
| `*` | `/api/auth/*` | Better Auth, including `sign-up/email` (with `username`), `sign-in/username`, `sign-out`, `get-session`, `change-password`, `list-accounts` |
| `GET` | `/api/auth/app-config` | Setup required (`setupRequired`)? Registration open? Jellyfin set up? |
| `POST` | `/api/auth/sign-in/jellyfin` | Sign in with a Jellyfin account |
| `POST` | `/api/auth/sign-in/social`, `/api/auth/link-social` | Start signing in via OIDC / link an account (`provider`: `oidc`) |
| `GET` | `/api/auth/callback/oidc` | Return from the OIDC provider |
| `POST` | `/api/auth/oidc/unlink` | Remove the OIDC link |
| `POST` | `/api/auth/set-password` | Set a password for a Jellyfin-only account |
| `GET`/`PUT` | `/api/admin/settings` | Server settings (admins only) |
| `GET` | `/api/admin/words?filter=&search=&offset=` | Manage words, `filter`: `attention`, `all` or `removed` (admins only) |
| `PUT` | `/api/admin/words/:id` | Change reading and meanings: `{ reading, meanings }` (admins only) |
| `GET` | `/api/admin/words/:id/correction?occurrenceId=&before=&after=&baseForm=` | Preview of a correction: affected places, existing words, suggestion from the dictionary (admins only) |
| `POST` | `/api/admin/words/:id/correction` | Assign places to the right word: `{ occurrenceId, before, after, baseForm, pos, reading, meanings, skip, only, remember }` (admins only) |
| `DELETE` | `/api/admin/words/:id/reports` | Close the reports for a word (admins only) |
| `POST` | `/api/review/:id/report` | Report the card's word: `{ reason, note, subtitleId, positionStart }`, `reason`: `word`, `meaning`, `reading` or `other` |
| `PATCH` | `/api/admin/words` | Remove or restore words: `{ ids, removed }` (admins only) |
| `GET` | `/api/admin/words/export?media=&season=&unit=` | Export words with meanings and sentences: all, those of a title (`media`, with `season` only one season, `none` for episodes without one) or of an episode or chapter (`unit`) (admins only) |
| `POST` | `/api/admin/words/import?apply=true` | Import an export or corrections (multipart: `file`), without `apply` only a preview (admins only) |
| `GET` | `/api/admin/words/ai?media=&season=&unit=` | Words waiting for an AI, per language, selection as above (admins only) |
| `GET` | `/api/admin/words/ai/export?language=&offset=&limit=&media=&season=&unit=` | Waiting words with instructions for the AI as a text file (admins only) |
| `POST` | `/api/admin/words/ai` | Let an AI check existing words too: `{ language, media, season, unit, onlyMissing }`, all words of the language without a selection (admins only) |
| `POST` | `/api/admin/words/ai/import` | Answer from the AI: `{ answer, apply }`, without `apply` only a preview (admins only) |
| `POST` | `/api/admin/words/ai/checked` | Mark waiting words as checked: `{ language, media, season, unit }` (admins only) |
| `DELETE` | `/api/admin/words/ai?language=&chosen=` | Process new words without an AI, with `chosen=true` only take existing words out again (admins only) |
| `GET` | `/api/admin/words/:id/scene?previous=` | Random video scene for the word, if possible not the subtitle line `previous` (admins only) |
| `GET` | `/api/admin/words/processing?language=` | Processing status of all words and estimated DeepL usage (admins only) |
| `POST` | `/api/admin/words/processing` | Process all words of a language again (admins only) |
| `POST` | `/api/admin/words/:id/translation` | Get meanings suggested by DeepL, with translated example sentences (admins only) |
| `GET` | `/api/admin/deepl/usage` | DeepL plan, usage and limit (admins only) |
| `GET` | `/api/admin/auto-import` | Automatic import: status and episodes waiting for subtitles (admins only) |
| `POST` | `/api/admin/auto-import/check` | Check for new episodes immediately (admins only) |
| `GET` | `/api/admin/dictionary` | Dictionary status (admins only) |
| `POST` | `/api/admin/dictionary/install` | Download the newest dictionary in the background (admins only) |
| `GET` | `/api/admin/version` | Running version, in the Docker image also the commit (admins only) |
| `GET`/`POST` | `/api/admin/users` | List / create users (admins only) |
| `PATCH`/`DELETE` | `/api/admin/users/:id` | Change admin rights (`isAdmin`) / delete an account (admins only) |
| `PUT` | `/api/admin/users/:id/access` | Change access: `{ libraries, maxAge, allowUnrated, titles: [{ mediaId, allowed }] }`, `libraries` are IDs, `null` = all (admins only) |
| `GET`/`PUT` | `/api/admin/default-access` | Access for new accounts, same structure (admins only) |
| `GET`, `POST` | `/api/admin/libraries` | List libraries or create one: `{ name }` (admins only) |
| `PUT`, `DELETE` | `/api/admin/libraries/:id?moveTo=` | Rename (`{ name }`) or delete a library. Its titles move to `moveTo` (admins only) |
| `POST` | `/api/admin/libraries/:id/media` | Move titles into this library: `{ mediaIds }` (admins only) |
| `GET` | `/api/admin/titles` | All titles with age rating (admins only) |
| `PUT` | `/api/admin/titles/:id/age-rating` | Set the age rating: `{ ageRating }`, `null` = automatic (admins only) |
| `POST` | `/api/admin/titles/age-ratings` | Load age ratings from Jellyfin and TMDB (admins only) |
| `POST` | `/api/admin/users/:id/password` | Set a new password (`newPassword`), ends all sessions (admins only) |

All routes except `/api/health` and `/api/auth/*` require signing in; `/api/v1/stats` requires the personal API token instead.

## Tests

```bash
npm test               # backend and frontend (Vitest), with SQLite
npm run test:postgres -w backend   # the same with Postgres, runs in the test process without a server
npm run typecheck      # backend and frontend
```
