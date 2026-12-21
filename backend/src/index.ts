import { initTokenizer, tokenize, closeTokenizer } from "./tokenize.js";
import {
  initJmdict,
  lookupWord,
  findExactCandidates,
  closeJmdict,
} from "./jmdict.js";
//import { db } from "./db/index.js";
import "./db/index.js";




await initTokenizer();
await initJmdict();

/*const units = tokenize("私は昨日学校でパンを食べました。");

for (const unit of units) {
  const result = await lookupWord(
    unit.surface,
    "ger",
    unit.pos,
  );

  console.log(
    `${unit.surface} (${unit.baseForm}) [${unit.pos}]`,
  );

  console.log(
    "  Bedeutung:",
    result.length > 0 ? result.join(", ") : "keine",
  );

  console.log(
    "  Tokens:",
    unit.tokens.map((token) => token.surface).join(" + "),
  );

  console.log();
}*/

closeJmdict();
closeTokenizer();