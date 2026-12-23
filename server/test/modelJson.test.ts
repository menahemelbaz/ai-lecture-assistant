// Repair of single LaTeX backslashes in the model's JSON. Every raw text is a
// String.raw literal, so its backslashes are exactly what the model wrote.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseModelJson } from "../src/modelJson.js";
import { buildQuizQuestionMessages } from "../src/prompts.js";
import { textOf } from "./helpers.js";

/** Parses {"t": "<raw>"} and returns t. */
function parse(raw: string): string {
  return (parseModelJson(`{"t": "${raw}"}`) as { t: string }).t;
}

test("model JSON: commands that look like JSON escapes are restored in math", () => {
  for (const latex of [
    String.raw`$NP \nsubseteq P$`,
    String.raw`$a \neq b$`,
    String.raw`$a \ne b$`,
    String.raw`$x \notin A$`,
    String.raw`$2 \times 3$`,
    String.raw`$\frac{1}{2}$`,
    String.raw`$\beta + \rho$`,
    String.raw`$\nu \to \theta$`,
    String.raw`$$\nexists x: \text{even}$$`,
    String.raw`\(f \not= g\)`,
    String.raw`\[\left( x \right)\]`,
    String.raw`$a$$b \ne c$`,
  ]) {
    assert.equal(parse(latex), latex);
  }
});

test("model JSON: other single-backslash commands no longer fail", () => {
  for (const latex of [
    String.raw`$A \subseteq B$`,
    String.raw`$x \in A$`,
    String.raw`\(x\)`,
    String.raw`$\{1, 2\}$`,
    String.raw`$\upsilon \cup \Rightarrow$`,
    String.raw`5\$`,
  ]) {
    assert.throws(() => JSON.parse(`{"t": "${latex}"}`));
    assert.equal(parse(latex), latex);
  }
});

test("model JSON: correctly escaped text is unchanged", () => {
  for (const value of [
    String.raw`$NP \nsubseteq P$, $\frac{1}{2}$, $x \in A$, $a \ne b$`,
    String.raw`\(a \to b\) and \[a \\ b\]`,
    String.raw`$$\begin{matrix} a \\ \nu \\[2pt] c \end{matrix}$$`,
    "$$\ne^x = \\frac{a}{b}\n$$",
    "$$a \\\\\ne^x$$",
    'line\n\tindented "quoted" a/b C:\\new',
  ]) {
    assert.deepEqual(parseModelJson(JSON.stringify({ t: value })), { t: value });
    assert.deepEqual(parseModelJson(JSON.stringify({ t: value }, null, 2)), { t: value });
  }
});

test("model JSON: a real newline between sentences stays a newline", () => {
  assert.equal(parse(String.raw`משפט ראשון.\nמשפט שני.`), "משפט ראשון.\nמשפט שני.");
  assert.equal(parse(String.raw`First.\nSecond.\n\nThird.`), "First.\nSecond.\n\nThird.");
  // Newline + "exists", "under" and "ot", tab + "o": commands only inside math.
  assert.equal(parse(String.raw`$x$\nexists`), "$x$\nexists");
  assert.equal(parse(String.raw`One\nunder $x$\not \to`), "One\nunder $x$\not \to");
  assert.equal(parse(String.raw`$x$ is\nu`), "$x$ is\nu");
  // A lone dollar does not open a math segment.
  assert.equal(parse(String.raw`It costs $5\nu`), "It costs $5\nu");
});

test("model JSON: a math segment does not continue into the next string", () => {
  assert.deepEqual(parseModelJson(String.raw`["costs $5", "a\nu", "$b \nu$"]`), [
    "costs $5",
    "a\nu",
    String.raw`$b \nu$`,
  ]);
});

test("model JSON: escaped quotes, slashes and Unicode escapes still work", () => {
  assert.equal(parse(String.raw`\"\u05D0\" a\/b`), '"א" a/b');
  assert.equal(parse(String.raw`$\"a\" \ne b$`), String.raw`$"a" \ne b$`);
});

test("model JSON: Hebrew text between two formulas is preserved", () => {
  const text = String.raw`אם $A \nsubseteq B$ אז קיים $x \in A$ כך ש-$x \notin B$`;
  assert.equal(parse(text), text);
});

test("model JSON: invalid JSON still throws", () => {
  for (const raw of ["", "not json", '{"t": "cut', String.raw`{"t": "$a \ne`]) {
    assert.throws(() => parseModelJson(raw), SyntaxError);
  }
});

test("quiz question prompt: the LaTeX examples show two backslashes", () => {
  const system = textOf(buildQuizQuestionMessages("topic", "transcript")[0]);

  assert.ok(system.includes(String.raw`$A \\nsubseteq B$`));
  assert.ok(system.includes(String.raw`$\\frac{1}{2}$`));
});
