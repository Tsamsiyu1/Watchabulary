import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import type { Db } from "../src/db/index.js";
import { importSubtitles } from "../src/import/import-subtitles.js";
import { PATTERNS, type PatternId } from "../src/lib/japanese/pattern-texts.js";
import { findPatterns } from "../src/lib/japanese/patterns.js";
import { Tokenizer } from "../src/lib/japanese/tokenize.js";
import { buildApp } from "../src/server/app.js";
import type { SentencePattern } from "../src/vocabulary/sentence-grammar.js";
import { cookieOf, ORIGIN, testAuth } from "./helpers/auth.js";
import { createTestDb } from "./helpers/db.js";

/** Sätze mit genau den Mustern, die erkannt werden sollen, in der Reihenfolge des Satzes */
const SENTENCES: [string, ...PatternId[]][] = [
  ["ご飯を食べている", "teIru"],
  ["まだ終わってない", "teIru"],
  ["窓が開けてある", "teAru"],
  ["宿題を忘れてしまいました", "teShimau"],
  ["全部食べちゃった", "teShimau"],
  ["言っといてくれ", "teOku", "teKudasai"],
  ["着てみたい", "teMiru", "tai"],
  ["持って行くよ", "teIku"],
  ["ちょっと行ってくる", "teKuru"],
  ["助けてくれてありがとう", "teKureru"],
  ["殺してやる", "teAgeru"],
  ["見せてもらえますか", "teMorau"],
  ["やらせてください", "causative", "teKudasai"],
  ["彼に来てほしい", "teHoshii"],
  ["言わないでください", "naideKudasai"],
  ["行かないでほしい", "naideHoshii"],
  ["もう帰っていいぞ", "teMoIi"],
  ["無理しなくてもいいよ", "nakuteMoIi"],
  ["ここで吸ってはいけません", "teWaIkenai"],
  ["見ちゃだめ", "teWaIkenai"],
  ["手を洗ってから", "teKara"],
  ["雨が降っても行く", "teMo"],
  ["生きていてよかった", "teIru", "teYokatta"],
  ["泣いてばかりいる", "teBakari"],
  ["薬を飲まなければなりません", "must"],
  ["勝たねばならない", "must"],
  ["勉強しないといけない", "must"],
  ["もう行かなきゃ", "must"],
  ["急がなくちゃ", "must"],
  ["認めざるを得ない", "zaruWoEnai"],
  ["何も食べないで寝た", "naide"],
  ["何も言わずに帰った", "zuNi"],
  ["飲まずにはいられない", "zuNiWaIrarenai"],
  ["雨が降ったら帰る", "tara"],
  ["医者に行ったらどう？", "taraDou"],
  ["どうすればいいの", "baIi"],
  ["言わなきゃよかった", "baYokatta"],
  ["行けばわかる", "ba"],
  ["行くなら今だ", "nara"],
  ["晴れるといいね", "toIi"],
  ["休んだほうがいい", "houGaIi"],
  ["日本に行ったことがある", "taKotoGaAru"],
  ["そんなの見たことないぞ", "taKotoGaAru"],
  ["泳ぐことができます", "kotoGaDekiru"],
  ["漢字が読めるの？", "potential"],
  ["行くことにした", "kotoNiSuru"],
  ["転校することになった", "kotoNiNaru"],
  ["野菜を食べるようにする", "youNiSuru"],
  ["目が見えるようになった", "youNiNaru"],
  ["見つかりませんように！", "youNiWish"],
  ["落ちないように気をつけて", "naiYouNi"],
  ["会いたかった", "tai"],
  ["子供は見たがる", "tagaru"],
  ["行きましょう", "volitional"],
  ["ドアを開けようとした", "youToSuru"],
  ["留学しようと思う", "youToOmou"],
  ["どうするつもりだ", "tsumori"],
  ["映画を見に行く", "niIku"],
  ["夢のために戦う", "tameNi"],
  ["明日は雨かもしれない", "kamoshirenai"],
  ["もう着いただろう", "darou"],
  ["もう来るはずだ", "hazu"],
  ["できるはずがない", "hazuGaNai"],
  ["犯人に違いない", "niChigaiNai"],
  ["彼は結婚するらしい", "rashii"],
  ["子供みたいだ", "mitai"],
  ["夢のようだ", "noYou"],
  ["誰か来たようだ", "youDa"],
  ["おいしそう！", "souLook"],
  ["明日は雨が降るそうです", "souHearsay"],
  ["飽きっぽいな", "ppoi"],
  ["大丈夫かな", "kana"],
  ["本当かどうか分からない", "kaDouKa"],
  ["勝つとは限らない", "toWaKagiranai"],
  ["謝るべきだ", "beki"],
  ["どこへ行くんだ", "noDa"],
  ["忙しいので帰ります", "node"],
  ["約束したのに", "noni"],
  ["知らないくせに", "kuseNi"],
  ["君のおかげで助かった", "okageDe"],
  ["お前のせいだ", "seiDe"],
  ["だから怒るわけだ", "wakeDa"],
  ["そんなわけない", "wakeGaNai"],
  ["嫌いなわけじゃない", "wakeJaNai"],
  ["負けるわけにはいかない", "wakeNiWaIkanai"],
  ["寝る前に歯を磨く", "maeNi"],
  ["食べた後で", "taAto"],
  ["忘れないうちに", "uchiNi"],
  ["服を着たまま寝た", "mama"],
  ["着いたばかりだ", "taBakari"],
  ["死ぬところだった", "tokoroDatta"],
  ["泣きながら帰った", "nagara"],
  ["泣いたり笑ったりする", "tari"],
  ["高すぎる", "sugiru"],
  ["使いやすい", "yasui"],
  ["言いにくい", "nikui"],
  ["雨が降り始めた", "hajimeru"],
  ["走り続けろ", "tsuzukeru"],
  ["書き終わった", "owaru"],
  ["急に泣き出した", "dasu"],
  ["無理やり食べさせられた", "causativePassive"],
  ["先生に怒られた", "passive"],
  ["食べられない", "rareru"],
  ["早く寝なさい", "nasai"],
  ["動くな！", "prohibition"],
  ["少々お待ちください", "oKudasai"],
  ["水しか飲まない", "shika"],
  ["逃げるしかない", "shikaNai"],
  ["君さえいれば", "saeBa", "ba"],
  ["見れば見るほど", "baHodo"],
  ["俺にとって大事な人だ", "niTotte"],
  ["君について話す", "niTsuite"],
  ["人によって違う", "niYotte"],
  ["目上の人に対して失礼だ", "niTaishite"],
  ["佐藤という男", "toIu"],
  ["誰よりも強い", "yori"],
  ["お前なんて嫌いだ", "nante"],
  ["何だっけ", "kke"],
];

/** Sieht nur so aus wie ein Muster oder ist nicht eindeutig */
const NOTHING = [
  "猫が魚を食べました。",
  "早くしないと、遅れるよ",
  "食べなきゃ死ぬよ",
  "そういえば昨日",
  "もしかしたら来る",
  "大したことない",
  "そういうことになる",
  "前にも言ったように",
  "そのために来た",
  "買い物に行く",
  "この方がいい",
  "行くのに一時間かかる",
  "赤いのにする",
  "俺のうちに来い",
  "そのままでいい",
  "わがままだ",
  "パパとママ",
  "残念ながら無理だ",
  "目の前を通り過ぎる",
  "思い出した",
  "お休みなさい",
  "行ってらっしゃい",
  "ごめんなさい",
  "よく食べるな",
  "手にとって見て",
  "何という奴だ",
  "それより急げ",
  "どうしても行く",
  "言うことを聞け",
  "誰にも言うんじゃないぞ",
  "かわいそうに",
  "そうだね",
  "ここは俺の働くところだ",
  "お世話になりました",
  "言い訳するな",
];

describe("Satzmuster", () => {
  let tokenizer: Tokenizer;
  beforeAll(async () => {
    tokenizer = await Tokenizer.create();
  });
  afterAll(() => tokenizer.close());

  const find = (text: string) => findPatterns(tokenizer.tokenize(text).units, tokenizer.analyze(text));

  it.each(SENTENCES)("erkennt in %s: %s", (text, ...expected) => {
    expect(find(text).map((match) => match.id)).toEqual(expected);
  });

  it.each(NOTHING)("findet nichts in %s", (text) => {
    expect(find(text)).toEqual([]);
  });

  it("hat zu jedem Muster einen Testsatz", () => {
    const tested = new Set(SENTENCES.flatMap(([, ...ids]) => ids));
    expect(Object.keys(PATTERNS).filter((id) => !tested.has(id as PatternId))).toEqual([]);
  });

  it("markiert ganze Wörter im Satz", () => {
    const text = "もう、宿題を忘れてしまいました。";
    const [match] = find(text);
    expect(text.slice(match.start, match.end)).toBe("忘れてしまいました");
  });

  it("nennt ein Muster je Satz nur einmal", () => {
    expect(find("食べたいし、飲みたい").map((match) => match.id)).toEqual(["tai"]);
  });

  describe("auf der Lernkarte", () => {
    let db: Db;
    let app: FastifyInstance;
    let cookie: string;

    beforeEach(async () => {
      db = await createTestDb();
      app = await buildApp({ db, tokenizer, dictionary: null, auth: testAuth({ db }) });
      cookie = cookieOf(await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: { origin: ORIGIN }, payload: { username: "marcel", password: "geheim123" } }));
      await importSubtitles(db, tokenizer, null, { content: "1\n00:00:01,000 --> 00:00:02,000\n宿題を忘れちゃった。\n", media: { title: "Test", type: "movie" }, unit: { type: "movie" } });
    });

    const learn = (nativeLanguage: string, learningLanguage: string) =>
      app.inject({ method: "PUT", url: "/api/settings", headers: { cookie, origin: ORIGIN }, payload: { nativeLanguage, learningLanguage } });
    const get = (id: number | string, headers: Record<string, string> = { cookie }) => app.inject({ url: `/api/subtitles/${id}/grammar`, headers });

    it("erklärt in der eigenen Sprache", async () => {
      await learn("de", "ja");
      expect((await get(1)).json<SentencePattern[]>()).toEqual([{ id: "teShimau", label: "〜てしまう", text: "忘れちゃった", ...PATTERNS.teShimau.de }]);
      await learn("en", "ja");
      expect((await get(1)).json<SentencePattern[]>()).toMatchObject([PATTERNS.teShimau.en]);
    });

    it("zeigt nur Sätze, die der Nutzer sehen darf", async () => {
      expect((await get(1, {})).statusCode).toBe(401);
      expect((await get("x")).statusCode).toBe(400);
      expect((await get(999)).statusCode).toBe(404);
      await learn("de", "en");
      expect((await get(1)).statusCode).toBe(404);
    });
  });
});
