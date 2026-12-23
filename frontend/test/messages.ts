import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { englishGrammarLabels } from "../../backend/src/lib/english/grammar";
import { grammarLabels } from "../../backend/src/lib/japanese/grammar";

const root = fileURLToPath(new URL("../../", import.meta.url));

export const sourceFiles = (directory: string) =>
  readdirSync(root + directory, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(ts|vue)$/.test(name))
    .map((name) => ({ path: `${directory}/${name.replaceAll("\\", "/")}`, text: readFileSync(`${root}${directory}/${name}`, "utf8") }));

/** Läuft nur auf der Kommandozeile oder beim Start, das sieht niemand in der App */
const NOT_SHOWN = /^backend\/src\/(cli|db|config\.ts|reminders)/;
/** Fehler im Programm, keine Meldungen an jemanden */
const INTERNAL = /^(User 42 not found|Unknown learning mode|New cards per day)/;

/** Alle Fassungen eines Texts, für Eingesetztes steht 42 oder eine Sprache. Bei Fallunterscheidungen zählt jeder Zweig. */
function variants(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return variants(node.expression);
  if (ts.isConditionalExpression(node)) return [...variants(node.whenTrue), ...variants(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return variants(node.right);
    if (node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return [];
    return variants(node.left).flatMap((left) => variants(node.right).map((right) => left + right));
  }
  if (!ts.isTemplateExpression(node)) return [];
  return node.templateSpans.reduce(
    (texts, { expression, literal }) => {
      const inserted = expression.getText().startsWith("LANGUAGE_NAMES") ? ["Japanese"] : ts.isConditionalExpression(expression) ? variants(expression) : ["42"];
      return texts.flatMap((text) => inserted.map((value) => text + value + literal.text));
    },
    [node.head.text],
  );
}

/** Englische Texte im Backend, die in der App ankommen können: Fehler, Schritte, Gründe und Namen der Grammatik */
export function serverMessages(): string[] {
  const found = new Set<string>([...Object.values(grammarLabels), ...Object.values(englishGrammarLabels)]);
  const add = (node: ts.Expression) => {
    for (const text of variants(node)) if (/^["“A-Z42]/.test(text) && / |^Start|^Stop/.test(text) && !INTERNAL.test(text)) found.add(text);
  };
  for (const { path, text } of sourceFiles("backend/src")) {
    if (NOT_SHOWN.test(path)) continue;
    const visit = (node: ts.Node) => {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && /(Error|^super|step|progress|\.(refine|min|max|regex))$/.test(node.expression.getText())) node.arguments?.forEach(add);
      if (ts.isPropertyAssignment(node) && /^(error|message|step)$/.test(node.name.getText())) add(node.initializer);
      if (ts.isVariableDeclaration(node) && node.initializer && node.name.getText() === "reason") add(node.initializer);
      if (ts.isReturnStatement(node) && node.expression && path.endsWith("auth/oidc.ts")) add(node.expression);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  }
  // Aus Teilen zusammengesetzt, die an anderer Stelle stehen
  for (const language of ["Japanese", "English"]) for (const what of ["These subtitles contain", "This book contains"]) found.add(`${what} no ${language} text`);
  for (const action of ["change the role of", "reset the password of", "delete"]) found.add(`You cannot ${action} your own account`);
  for (const time of ["", " (resets in 3 hours)"]) {
    for (const hint of ["", " An OpenSubtitles account in the server settings raises the limit."]) found.add(`The daily OpenSubtitles download limit is reached${time}.${hint}`);
  }
  return [...found].filter((message) => !/^42 no |^This book contains$|^You cannot 42|^The daily OpenSubtitles .*42$/.test(message));
}
