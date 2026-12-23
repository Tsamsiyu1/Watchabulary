import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Db } from "../src/db/index.js";
import { createTestDb } from "./helpers/db.js";
import { jlptWords, learningProgress, lemmas, media, mediaUnits, reviewLogs, studies, users, wordForms } from "../src/db/schema.js";
import { fillMeanings } from "../src/dictionary/fill-meanings.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import type { Dictionary } from "../src/lib/japanese/dictionary.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { addExtraNewCards, addToDeck, answerCard, getNextCard, getOtherScene, getReviewCounts, getUpcomingExample, placeIndex, ratings } from "../src/review/review.js";
import { startStudy, type StudyTarget } from "../src/study/studies.js";
import { setNewCardOrder, setNewCardsPerDay } from "../src/users/settings.js";
import { setProgress } from "../src/users/users.js";

const srt = (lines: string[]) =>
  lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}\n`).join("\n");

const dictionary: Dictionary = {
  // Kennt jedes Wort außer 謎
  async lookup(baseForm) {
    const text = baseForm === "パン" ? "Brot" : `Bedeutung von ${baseForm}`;
    return baseForm === "謎" ? null : { jmdictId: baseForm, reading: null, meanings: [{ language: "eng", text }] };
  },
};

let tokenizer: Tokenizer;
let db: Db;
let userId: number;
let episode1: number;
let episode2: number;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const start = new Date("2027-01-04T08:00:00Z");
const dayStart = new Date("2027-01-04T00:00:00Z");
const scope = (extra: Partial<Parameters<typeof getNextCard>[2]> = {}) => ({ mode: "form" as const, dayStart, now: start, ...extra });

beforeAll(async () => {
  tokenizer = await Tokenizer.create();
});
afterAll(() => tokenizer.close());

beforeEach(async () => {
  db = await createTestDb();
  [{ id: userId }] = (await db.insert(users).values({ username: "marcel" }).returning({ id: users.id }).all());
  episode1 = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["パンを食べました。", "猫を見ました。"]),
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 1 },
    })
  ).mediaUnitId;
  episode2 = (
    await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["猫がいます。"]),
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 2 },
    })
  ).mediaUnitId;
});

const formId = async (surface: string) => (await db.select().from(wordForms).where(eq(wordForms.surface, surface)).get())!.id;

describe("Vokabeltrainer", () => {
  it("nimmt nur Wörter mit Status 'lernen' auf", async () => {
    expect(await getNextCard(db, userId, scope())).toBeNull();
    await setProgress(db, userId, "form", await formId("パン"), "learning");
    await setProgress(db, userId, "form", await formId("猫"), "known");

    const card = (await getNextCard(db, userId, scope()))!;
    expect(card).toMatchObject({ kind: "form", state: "new", text: "パン", meanings: ["Brot"] });
    expect(card.examples[0]).toMatchObject({ text: "パンを食べました。", positionStart: 0, positionEnd: 2, source: "Test · S1E1" });
    expect(Object.keys(card.intervals).sort()).toEqual(["again", "easy", "good", "hard"]);
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ new: 1, learning: 0, review: 0 });
  });

  it("plant mit FSRS: Nochmal kommt gleich wieder, Gut später", async () => {
    await setProgress(db, userId, "form", await formId("パン"), "learning");
    const card = (await getNextCard(db, userId, scope()))!;

    const again = await answerCard(db, userId, card.progressId, ratings.again, start);
    expect(again.state).toBe("learning");
    expect(new Date(again.dueAt).getTime() - start.getTime()).toBeLessThanOrEqual(MINUTE);

    // Noch nicht fällig, kommt nur auf Wunsch schon jetzt
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ new: 0, learning: 0, learningSoon: 1 });
    expect(await getNextCard(db, userId, scope())).toBeNull();
    expect((await getNextCard(db, userId, scope({ ahead: start })))?.progressId).toBe(card.progressId);

    const later = new Date(start.getTime() + 2 * MINUTE);
    expect(await getReviewCounts(db, userId, scope({ now: later }))).toMatchObject({ learning: 1 });
    await answerCard(db, userId, card.progressId, ratings.good, later);
    const good = await answerCard(db, userId, card.progressId, ratings.good, new Date(later.getTime() + 15 * MINUTE));
    expect(good.state).toBe("review");
    expect(new Date(good.dueAt).getTime() - later.getTime()).toBeGreaterThan(DAY / 2);

    const row = (await db.select().from(learningProgress).where(eq(learningProgress.id, card.progressId)).get())!;
    expect(row).toMatchObject({ correctCount: 2, wrongCount: 1 });
    expect((await db.select().from(reviewLogs).all()).map((log) => log.rating)).toEqual([1, 3, 3]);
  });

  it("zieht jede Lernkarte auf Wunsch nur einmal vor, auch wenn sie wieder falsch war", async () => {
    for (const word of ["パン", "猫"]) await setProgress(db, userId, "form", await formId(word), "learning");
    for (let i = 0; i < 2; i++) {
      await answerCard(db, userId, (await getNextCard(db, userId, scope()))!.progressId, ratings.again, start);
    }
    expect(await getNextCard(db, userId, scope())).toBeNull();

    const later = new Date(start.getTime() + 5000);
    const seen: string[] = [];
    for (let card = await getNextCard(db, userId, scope({ now: later, ahead: start })); card; card = await getNextCard(db, userId, scope({ now: later, ahead: start }))) {
      seen.push(card.text);
      await answerCard(db, userId, card.progressId, ratings.again, later);
    }
    expect(seen.sort()).toEqual(["パン", "猫"].sort());
    expect(await getReviewCounts(db, userId, scope({ now: later }))).toMatchObject({ learning: 0, learningSoon: 2, now: later.toISOString() });
    // Sobald sie fällig sind, kommen sie von selbst
    expect(await getNextCard(db, userId, scope({ now: new Date(later.getTime() + 2 * MINUTE) }))).not.toBeNull();
  });

  it("bringt auf Wunsch die häufigsten Wörter zuerst", async () => {
    const add = async (lines: string[], title: string, number: number) =>
      (
        await importSubtitles(db, tokenizer, dictionary, {
          content: srt(lines),
          media: { title, type: "anime" },
          unit: { type: "episode", season: 1, number },
        })
      ).mediaUnitId;
    const first = await add(["馬と犬。", "犬と鳥。"], "Neu", 1);
    await add(["鳥。", "鳥。"], "Neu", 2);
    const other = await add(["牛。", "牛。", "牛。", "牛。"], "Andere", 1);
    const mediaId = (await db.select().from(media).where(eq(media.title, "Neu")).get())!.id;
    for (const mode of ["form", "lemma"] as const) {
      await addToDeck(db, userId, { mediaId }, mode);
      await addToDeck(db, userId, { mediaUnitId: other }, mode);
    }
    await setNewCardOrder(db, userId, "common");
    expect((await getNextCard(db, userId, scope({ mediaUnitId: first })))?.text).toBe("犬");
    expect((await getNextCard(db, userId, scope({ mediaId })))?.text).toBe("鳥");
    for (const mode of ["form", "lemma"] as const) {
      const order: string[] = [];
      for (let card = await getNextCard(db, userId, scope({ mode })); card; card = await getNextCard(db, userId, scope({ mode }))) {
        order.push(card.text);
        await answerCard(db, userId, card.progressId, ratings.easy, start);
      }
      expect(order).toEqual(["牛", "鳥", "犬", "馬"]);
    }
  });

  it("begrenzt neue Karten pro Tag", async () => {
    await setNewCardsPerDay(db, userId, 1);
    await addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
    expect((await getReviewCounts(db, userId, scope())).new).toBe(1);

    const first = (await getNextCard(db, userId, scope()))!;
    await answerCard(db, userId, first.progressId, ratings.easy, start);
    expect((await getReviewCounts(db, userId, scope())).new).toBe(0);
    expect(await getNextCard(db, userId, scope())).toBeNull();

    // Am nächsten Tag gibt es wieder eine neue Karte
    const tomorrow = { dayStart: new Date(dayStart.getTime() + DAY), now: new Date(start.getTime() + DAY) };
    expect((await getReviewCounts(db, userId, scope(tomorrow))).new).toBe(1);
  });

  it("lernt auf Wunsch über das Tageslimit hinaus vor, nur heute", async () => {
    await setNewCardsPerDay(db, userId, 1);
    await addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
    const first = (await getNextCard(db, userId, scope()))!;
    await answerCard(db, userId, first.progressId, ratings.easy, start);
    const { newLater } = await getReviewCounts(db, userId, scope());
    expect(newLater).toBeGreaterThanOrEqual(2);

    await addExtraNewCards(db, userId, 1, scope());
    expect(await getReviewCounts(db, userId, scope())).toMatchObject({ new: 1, newLater: newLater - 1 });
    const second = (await getNextCard(db, userId, scope()))!;
    await answerCard(db, userId, second.progressId, ratings.easy, start);
    expect(await getNextCard(db, userId, scope())).toBeNull();

    // Auch mehrmals, und wenn das Limit inzwischen kleiner ist als das schon Gelernte
    await setNewCardsPerDay(db, userId, 0);
    await addExtraNewCards(db, userId, 1, scope());
    expect((await getReviewCounts(db, userId, scope())).new).toBe(1);

    // Morgen gilt wieder nur das Limit
    await setNewCardsPerDay(db, userId, 1);
    const tomorrow = { dayStart: new Date(dayStart.getTime() + DAY), now: new Date(start.getTime() + DAY) };
    expect((await getReviewCounts(db, userId, scope(tomorrow))).new).toBe(1);

    await expect(addExtraNewCards(db, userId, 0, scope())).rejects.toThrow();
    await expect(addExtraNewCards(db, userId, 1000, scope())).rejects.toThrow();
  });

  it("sagt den Satz der nächsten Karte voraus", async () => {
    await addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
    const upcoming = async (id: number, extra = {}) => (await getUpcomingExample(db, userId, id, scope(extra)))?.text ?? null;

    const first = (await getNextCard(db, userId, scope()))!;
    const predicted = await getUpcomingExample(db, userId, first.progressId, scope());
    await answerCard(db, userId, first.progressId, ratings.easy, start);
    const second = (await getNextCard(db, userId, scope()))!;
    expect(second.progressId).not.toBe(first.progressId);
    expect(predicted).toEqual(second.examples[0]);

    // Die aktuelle neue Karte ist die letzte für heute, danach kommt keine mehr
    await setNewCardsPerDay(db, userId, 2);
    expect(await upcoming(second.progressId)).toBeNull();
    // Fremde Karten verraten nichts
    expect(await getUpcomingExample(db, userId + 1, second.progressId, scope())).toBeNull();
  });

  it("zeigt bei mehr als drei Stellen drei zufällige, mit jeder Wiederholung andere", async () => {
    const more = await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["大きい猫がいます。", "猫と猫と犬。"]),
      media: { title: "Test", type: "anime" },
      unit: { type: "episode", season: 1, number: 3 },
    });
    // So steht in jedem Satz noch genau ein anderes neues Wort, und alle vier sind gleich leicht
    await setProgress(db, userId, "form", await formId("大きい"), "known");
    await setProgress(db, userId, "form", await formId("猫"), "learning");
    const texts: string[] = [];
    const others: string[] = [];
    let now = start;
    for (let i = 0; i < 25; i++) {
      const card = (await getNextCard(db, userId, scope({ now })))!;
      // Beim Neuladen bleibt es dieselbe
      expect((await getNextCard(db, userId, scope({ now })))!.examples).toEqual(card.examples);
      expect(new Set(card.examples.map((example) => example.subtitleId)).size).toBe(3);
      texts.push(card.examples[0].text);
      others.push(card.examples.slice(1).map((example) => example.text).join());
      now = new Date((await answerCard(db, userId, card.progressId, ratings.again, now)).dueAt);
    }
    expect(new Set(texts).size).toBe(4);
    expect(new Set(others).size).toBeGreaterThan(3);
    for (let i = 1; i < texts.length; i++) expect(texts[i]).not.toBe(texts[i - 1]);

    // Nur gewählte Folgen, und Stellen mit Video gehen vor
    for (let i = 0; i < 4; i++) {
      const one = (await getNextCard(db, userId, scope({ now, mediaUnitId: episode2 })))!;
      expect(one.examples[0].text).toBe("猫がいます。");
      now = new Date((await answerCard(db, userId, one.progressId, ratings.again, now)).dueAt);
    }
    await db.update(mediaUnits).set({ jellyfinItemId: "item" }).where(eq(mediaUnits.id, more.mediaUnitId)).run();
    await startStudy(db, userId, { mediaUnitId: more.mediaUnitId });
    expect((await getNextCard(db, userId, scope({ now })))!.examples[0].source).toBe("Test · S1E3");
  });

  describe("Sätze, in denen alles andere bekannt ist", () => {
    const lemmaId = async (baseForm: string) => (await db.select().from(lemmas).where(eq(lemmas.baseForm, baseForm)).get())!.id;
    const add = async (lines: string[], number: number) =>
      (
        await importSubtitles(db, tokenizer, dictionary, {
          content: srt(lines),
          media: { title: "Test", type: "anime" },
          unit: { type: "episode", season: 1, number },
        })
      ).mediaUnitId;

    it("gehen vor, danach kommen die mit den wenigsten neuen Wörtern", async () => {
      await add(["犬と猫と鳥。", "魚と猫と鳥と馬。", "犬と鳥と魚と馬と牛と猫。"], 3);
      for (const mode of ["form", "lemma"] as const) {
        const id = mode === "form" ? formId : lemmaId;
        await setProgress(db, userId, mode, await id("猫"), "learning");
        for (const word of ["犬", "鳥"]) await setProgress(db, userId, mode, await id(word), "known");
        // Neue Wörter sonst: 1 (見る), 1 (いる), 2 (魚, 馬), 3 (魚, 馬, 牛)
        let now = start;
        for (let i = 0; i < 8; i++) {
          const card = (await getNextCard(db, userId, scope({ mode, now })))!;
          expect(card.examples[0].text).toBe("犬と猫と鳥。");
          expect(card.examples.slice(1).map((example) => example.text).sort()).toEqual(["猫がいます。", "猫を見ました。"]);
          now = new Date((await answerCard(db, userId, card.progressId, ratings.again, now)).dueAt);
        }
      }
    });

    it("wechseln sich ab, wenn es mehrere gibt", async () => {
      await add(["犬と猫。", "鳥と猫。", "猫と魚と馬。", "猫と魚と牛。"], 3);
      await setProgress(db, userId, "form", await formId("猫"), "learning");
      for (const word of ["犬", "鳥"]) await setProgress(db, userId, "form", await formId(word), "known");
      const texts: string[] = [];
      let now = start;
      for (let i = 0; i < 6; i++) {
        const card = (await getNextCard(db, userId, scope({ now })))!;
        texts.push(card.examples[0].text);
        now = new Date((await answerCard(db, userId, card.progressId, ratings.again, now)).dueAt);
      }
      expect(new Set(texts)).toEqual(new Set(["犬と猫。", "鳥と猫。"]));
      for (let i = 1; i < texts.length; i++) expect(texts[i]).not.toBe(texts[i - 1]);
    });

    it("stehen auch bei höchstens drei Stellen vorne, aber nicht vor gewählten Folgen und Stellen mit Video", async () => {
      await setProgress(db, userId, "form", await formId("猫"), "learning");
      const { progressId } = (await getNextCard(db, userId, scope()))!;
      const texts = async (extra: object = {}) => (await getNextCard(db, userId, scope(extra)))!.examples.map((example) => example.text);
      expect(await texts()).toEqual(["猫を見ました。", "猫がいます。"]);

      // Eine andere Form von いる reicht, und im Trainer muss sie nur die Lernschritte hinter sich haben
      await add(["犬がいた。"], 3);
      const other = await setProgressCard("いた", { state: 1 });
      expect(await texts({ cards: [progressId] })).toEqual(["猫を見ました。", "猫がいます。"]);
      await db.update(learningProgress).set({ card: { state: 2, scheduledDays: 4 } }).where(eq(learningProgress.id, other)).run();
      expect(await texts({ cards: [progressId] })).toEqual(["猫がいます。", "猫を見ました。"]);

      expect((await texts({ cards: [progressId], mediaUnitId: episode1 }))[0]).toBe("猫を見ました。");
      await db.update(mediaUnits).set({ jellyfinItemId: "item" }).where(eq(mediaUnits.id, episode1)).run();
      await startStudy(db, userId, { mediaUnitId: episode1 });
      expect((await texts({ cards: [progressId] }))[0]).toBe("猫を見ました。");
    });

    it("dürfen ignorierte Wörter und solche ohne Bedeutung enthalten, bekannte anderer Nutzer zählen nicht", async () => {
      await add(["謎と猫と鳥。"], 3);
      await setProgress(db, userId, "form", await formId("猫"), "learning");
      const first = async () => (await getNextCard(db, userId, scope()))!.examples[0].text;
      const [other] = await db.insert(users).values({ username: "other" }).returning({ id: users.id }).all();
      await setProgress(db, other.id, "form", await formId("鳥"), "known");
      expect(await first()).toBe("猫を見ました。");
      await setProgress(db, userId, "form", await formId("鳥"), "ignored");
      expect(await first()).toBe("謎と猫と鳥。");
    });

    /** Karte im Trainer mit diesem Stand */
    async function setProgressCard(surface: string, card: Record<string, unknown>): Promise<number> {
      await setProgress(db, userId, "form", await formId(surface), "learning");
      const [row] = await db
        .update(learningProgress)
        .set({ card, nextReviewAt: new Date(start.getTime() + DAY) })
        .where(eq(learningProgress.formId, await formId(surface)))
        .returning({ id: learningProgress.id })
        .all();
      return row.id;
    }
  });

  it("wechselt reihum zwischen den Szenen eines Wortes", async () => {
    await setProgress(db, userId, "form", await formId("猫"), "learning");
    const { progressId, sceneCount } = (await getNextCard(db, userId, scope()))!;
    // „+ Study“ nimmt weitere Wörter auf, hier geht es immer um 猫
    const card = async () => (await getNextCard(db, userId, scope({ cards: [progressId] })))!;
    expect(sceneCount).toBe(0);
    expect(await getOtherScene(db, userId, progressId, scope())).toBeNull();

    // Nur eine Stelle mit Video: Von ihr aus gibt es keine andere
    const link = (id: number) => db.update(mediaUnits).set({ jellyfinItemId: `item${id}` }).where(eq(mediaUnits.id, id)).run();
    await link(episode2);
    // Ohne „+ Study“ bleibt es beim Satz
    expect((await card()).sceneCount).toBe(0);
    expect((await card()).examples.every((example) => example.jellyfinItemId === null)).toBe(true);
    expect(await getOtherScene(db, userId, progressId, scope())).toBeNull();
    await startStudy(db, userId, { mediaUnitId: episode2 });
    expect((await card()).sceneCount).toBe(1);
    const only = (await getOtherScene(db, userId, progressId, scope()))!;
    expect((await card()).examples[0].subtitleId).toBe(only.subtitleId);
    expect(only.text).toBe("猫がいます。");
    expect(await getOtherScene(db, userId, progressId, scope(), only.subtitleId)).toBeNull();

    await link(episode1);
    expect((await card()).sceneCount).toBe(1);
    await startStudy(db, userId, { mediaUnitId: episode1 });
    expect((await card()).sceneCount).toBe(2);
    const second = (await getOtherScene(db, userId, progressId, scope(), only.subtitleId))!;
    expect(second.text).toBe("猫を見ました。");
    expect(await getOtherScene(db, userId, progressId, scope(), second.subtitleId)).toEqual(only);

    // Karten anderer Nutzer
    expect(await getOtherScene(db, userId + 1, progressId, scope())).toBeNull();
  });

  it("zeigt Videos nur aus dem, was der Nutzer lernt: Serie, Staffel, Folge oder Film", async () => {
    const season2 = (
      await importSubtitles(db, tokenizer, dictionary, { content: srt(["猫だ。"]), media: { title: "Test", type: "anime" }, unit: { type: "episode", season: 2, number: 1 } })
    ).mediaUnitId;
    const movie = (
      await importSubtitles(db, tokenizer, dictionary, { content: srt(["猫が寝る。"]), media: { title: "Film", type: "anime" }, unit: { type: "movie", season: null, number: null } })
    ).mediaUnitId;
    await db.update(mediaUnits).set({ jellyfinItemId: "item" }).run();
    await setProgress(db, userId, "form", await formId("猫"), "learning");
    const { mediaId } = (await db.select().from(mediaUnits).where(eq(mediaUnits.id, episode1)).get())!;
    const { progressId } = (await getNextCard(db, userId, scope()))!;
    // „+ Study“ nimmt weitere Wörter auf, hier geht es immer um 猫
    const cat = async () => (await getNextCard(db, userId, scope({ cards: [progressId] })))!;

    const cases: [StudyTarget, number[]][] = [
      [{ mediaUnitId: movie }, [movie]],
      [{ mediaId, season: 2 }, [season2]],
      [{ mediaId, season: 1 }, [episode1, episode2]],
      [{ mediaId }, [episode1, episode2, season2]],
    ];
    for (const [target, units] of cases) {
      await db.delete(studies).run();
      await startStudy(db, userId, target);
      const card = await cat();
      expect(card.sceneCount).toBe(units.length);
      // Auch der Satz kommt bevorzugt von dort
      expect(units).toContain(card.examples[0].mediaUnitId);
      expect(card.examples.filter((e) => e.jellyfinItemId !== null).map((e) => e.mediaUnitId).sort()).toEqual(units);
    }

    // „+ Study“ eines anderen Nutzers zählt nicht
    await db.delete(studies).run();
    const [other] = await db.insert(users).values({ username: "other" }).returning({ id: users.id }).all();
    await startStudy(db, other.id, { mediaId });
    expect((await cat()).sceneCount).toBe(0);
  });

  it("verteilt die Stellen gleichmäßig", () => {
    expect([placeIndex(1, 9, 0), placeIndex(1, 9, 1), placeIndex(1, 0, 3)]).toEqual([0, 0, 0]);
    // Mehr als drei Stellen: schon beim ersten Mal eine zufällige
    expect(new Set(Array.from({ length: 100 }, (_, id) => placeIndex(id, 0, 5))).size).toBe(5);
    const hits = [0, 0, 0];
    for (let id = 1; id <= 300; id++) hits[placeIndex(id, 4, 3)]++;
    for (const count of hits) expect(count).toBeGreaterThan(60);
  });

  it("filtert nach Episode und Lernmodus", async () => {
    await addToDeck(db, userId, { mediaUnitId: episode1 }, "form");
    const ep2 = scope({ mediaUnitId: episode2 });
    expect((await getReviewCounts(db, userId, ep2)).new).toBe(1);
    expect(await getNextCard(db, userId, ep2)).toMatchObject({ text: "猫" });
    // Beispiel aus der gewählten Episode zuerst
    expect((await getNextCard(db, userId, ep2))!.examples[0].text).toBe("猫がいます。");

    expect(await getNextCard(db, userId, scope({ mode: "lemma" }))).toBeNull();
  });

  it("nimmt eine Episode in Reihenfolge auf und lässt Bekanntes draußen", async () => {
    const pan = (await db.select().from(lemmas).where(eq(lemmas.baseForm, "パン")).get())!;
    await setProgress(db, userId, "lemma", pan.id, "known");
    expect(await addToDeck(db, userId, { mediaUnitId: episode1 }, "lemma")).toBe(3);
    expect(await addToDeck(db, userId, { mediaUnitId: episode1 }, "lemma")).toBe(0);

    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const card = (await getNextCard(db, userId, scope({ mode: "lemma" })))!;
      order.push(card.text);
      await answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    expect(order).toEqual(["食べる", "猫", "見る"]);
  });

  it("nimmt Staffel oder Serie auf, Staffeln und Folgen der Reihe nach", async () => {
    const add = async (text: string, season: number | null, number: number, title = "Test") =>
      await importSubtitles(db, tokenizer, dictionary, {
        content: srt([text]),
        media: { title, type: "anime" },
        unit: { type: "episode", season, number },
      });
    // Absichtlich nicht in der richtigen Reihenfolge importiert
    await add("鳥。", 0, 1);
    await add("魚。", 2, 2);
    await add("犬と猫。", 2, 1);
    await add("馬。", null, 9);
    await add("牛。", 1, 1, "Andere");
    const mediaId = (await db.select().from(media).where(eq(media.title, "Test")).get())!.id;

    expect(await addToDeck(db, userId, { mediaId, season: 2 }, "form")).toBe(3);
    const season2 = scope({ mediaId, season: 2 });
    expect((await getReviewCounts(db, userId, season2)).new).toBe(3);
    expect((await getReviewCounts(db, userId, scope({ mediaId, season: 1 }))).new).toBe(1); // 猫
    expect((await getReviewCounts(db, userId, scope({ mediaId, season: null }))).new).toBe(0);

    expect(await addToDeck(db, userId, { mediaId }, "form")).toBeGreaterThan(4);
    expect(await addToDeck(db, userId, { mediaId }, "form")).toBe(0);
    const order: string[] = [];
    for (let card = await getNextCard(db, userId, scope({ mediaId })); card; card = (await getNextCard(db, userId, scope({ mediaId })))) {
      order.push(card.text);
      await answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    // Staffel 1 kommt zuerst, obwohl Staffel 2 früher aufgenommen wurde
    expect(order.slice(0, 3)).toEqual(["パン", "食べました", "猫"]);
    expect(order.slice(-4)).toEqual(["犬", "魚", "鳥", "馬"]);
    expect(order).not.toContain("牛");
  });

  it("bringt auf Wunsch die einfachen Wörter zuerst, je Serie, Staffel oder Folge", async () => {
    const level = (word: string, level: number) => ({ jmdictId: word, level, kanji: word, kana: word });
    await db.delete(jlptWords).run();
    await db.insert(jlptWords).values([level("鳥", 5), level("魚", 4), level("馬", 1), level("牛", 5)]).run();
    const add = async (text: string, title: string, season: number, number: number) =>
      (
        await importSubtitles(db, tokenizer, dictionary, {
          content: srt([text]),
          media: { title, type: "anime" },
          unit: { type: "episode", season, number },
        })
      ).mediaUnitId;
    const first = await add("馬と犬と魚。", "Neu", 1, 1);
    await add("鳥。", "Neu", 1, 2);
    await add("牛。", "Neu", 2, 1);
    const mediaId = (await db.select().from(media).where(eq(media.title, "Neu")).get())!.id;
    await addToDeck(db, userId, { mediaId }, "form");
    const other = await add("鳥と虎。", "Andere", 1, 1);
    await db.insert(jlptWords).values(level("虎", 5)).run();
    await addToDeck(db, userId, { mediaUnitId: other }, "form");

    const next = async (extra: object = {}) => (await getNextCard(db, userId, scope(extra)))?.text;
    expect(await next({ mediaId })).toBe("馬");
    await setNewCardOrder(db, userId, "easy");
    expect(await next({ mediaUnitId: first })).toBe("魚");
    expect(await next({ mediaId, season: 2 })).toBe("牛");

    const order: string[] = [];
    for (let card = await getNextCard(db, userId, scope()); card; card = await getNextCard(db, userId, scope())) {
      order.push(card.text);
      await answerCard(db, userId, card.progressId, ratings.easy, start);
    }
    // Gleiche Stufe: wie in der Serie. Ohne Stufe zuletzt, die zweite Serie erst danach.
    expect(order).toEqual(["鳥", "牛", "魚", "馬", "犬", "虎"]);
  });

  it("bringt neue Wörter in der Reihenfolge der Serie, egal wann sie dazukamen", async () => {
    const add = async (lines: string[], title: string, number: number) =>
      (
        await importSubtitles(db, tokenizer, dictionary, {
          content: srt(lines),
          media: { title, type: "anime" },
          unit: { type: "episode", season: 1, number },
        })
      ).mediaUnitId;
    const studied = async (mode: "form" | "lemma", extra: object = {}) => {
      const seen: string[] = [];
      for (let card = await getNextCard(db, userId, scope({ mode, ...extra })); card; card = (await getNextCard(db, userId, scope({ mode, ...extra })))) {
        seen.push(`${card.text} ${card.examples[0].source}`);
        await answerCard(db, userId, card.progressId, ratings.easy, start);
      }
      return seen;
    };
    // "Andere" ist früher importiert, gelernt wird aber zuerst "Neu". 猫 kommt in allen Serien vor.
    await add(["牛と猫と犬。"], "Andere", 1);
    const later = await add(["とても大きな魚と鳥。", "鳥。"], "Neu", 2);
    await addToDeck(db, userId, { mediaUnitId: later }, "form");
    const earlier = await add(["馬と猫と大きな鳥。"], "Neu", 1);
    await addToDeck(db, userId, { mediaUnitId: earlier }, "form");
    await setProgress(db, userId, "form", await formId("牛"), "learning");
    await addToDeck(db, userId, { mediaUnitId: earlier }, "lemma");

    // Eine einzelne Folge hat ihre eigene Reihenfolge
    expect((await getNextCard(db, userId, scope({ mediaUnitId: later })))?.examples[0].source).toBe("Neu · S1E2");
    const order = await studied("form");
    // 猫 hat mehr als drei Stellen, sein Satz ist zufällig
    expect(order.slice(0, 4)).toEqual(["馬 Neu · S1E1", expect.stringMatching(/^猫 /), "大きな Neu · S1E1", "鳥 Neu · S1E1"]);
    expect(order).toContain("魚 Neu · S1E2");
    expect(order.at(-1)).toBe("牛 Andere · S1E1");
    expect((await studied("lemma")).slice(0, 2)).toEqual(["馬 Neu · S1E1", expect.stringMatching(/^猫 /)]);
  });

  it("lässt Wörter ohne Bedeutung draußen, bis sie eine bekommen", async () => {
    const { mediaUnitId } = await importSubtitles(db, tokenizer, dictionary, {
      content: srt(["謎と鳥。"]),
      media: { title: "Rätsel", type: "movie" },
      unit: { type: "movie" },
    });
    // Aus der Zeit, als das noch ging
    await setProgress(db, userId, "form", await formId("謎"), "learning");
    const only = scope({ mediaUnitId });
    expect(await getNextCard(db, userId, only)).toBeNull();
    expect((await getReviewCounts(db, userId, only)).new).toBe(0);
    expect(await addToDeck(db, userId, { mediaUnitId }, "form")).toBe(1);
    expect((await getNextCard(db, userId, only))?.text).toBe("鳥");
    expect(await addToDeck(db, userId, { mediaUnitId }, "lemma")).toBe(1);

    const filled = await fillMeanings(db, "ja", { lookup: async (b) => ({ jmdictId: "1", reading: "なぞ", meanings: [{ language: "eng", text: b }] }) });
    expect(filled).toBeGreaterThan(0);
    expect((await getReviewCounts(db, userId, only)).new).toBe(2);
  });

  it("lehnt fremde oder nicht aufgenommene Karten ab", async () => {
    await setProgress(db, userId, "form", await formId("パン"), "known");
    const row = (await db.select().from(learningProgress).get())!;
    await expect(answerCard(db, userId, row.id, ratings.good)).rejects.toThrow(/not in the trainer/);
    await expect(answerCard(db, userId + 1, row.id, ratings.good)).rejects.toThrow(/not found/);
  });
});
