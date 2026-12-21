
import { Suzume } from "@libraz/suzume";
import { initTokenizer, tokenize, closeTokenizer } from "./tokenize.ts";

const testForms = [
  "食べません",
  "食べました",
  "してくれません",
  "読んでくれました",
  "書いています",
  "飲まなかった",
  "行ってしまった",
  "見られませんでした",
  "していただきました",
  "食べている",
  "食べてしまう",
  "読んでいる",
  "行かなかった",
  "高くなかった",
  "学生ではありません",
];

const suzume = await Suzume.create();
await initTokenizer();

try {
  for (const text of testForms) {
    console.log(`\n========== ${text} ==========`);

    console.log("Gruppierung:");
    for (const unit of tokenize(text)) {
      console.log(`${unit.surface} → ${unit.baseForm} [${unit.pos}]`);
    }

    console.log("Originale Suzume-Tokens:");
    for (const token of suzume.analyze(text)) {
      console.log({
        surface: token.surface,
        baseForm: token.baseForm,
        pos: token.pos,
        conjType: token.conjType,
        conjForm: token.conjForm,
        extendedPos: token.extendedPos,
      });
    }
  }
} finally {
  closeTokenizer();
  suzume.destroy();
}