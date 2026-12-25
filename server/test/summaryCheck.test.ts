// The check of every generated summary: corrections, invalid replies, failures
// of the check, the time budget, the charged action and costs.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRequest } from "../src/ai.js";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import {
  buildSummaryCheckMessages,
  buildSummaryMessages,
  MAX_SUMMARY_CORRECTIONS,
} from "../src/prompts.js";
import {
  AUTH,
  devUserId,
  isSummaryCheck,
  makeApp,
  makeClock,
  makeFakeAi,
  summaryCheckReply,
  TEST_ENV,
  textOf,
} from "./helpers.js";

const LECTURE = "היום נדבר על המחלקות PF ו-PC ועל הקשר שלהן לשאלה האם P שווה NP.";
const NOON = "2026-12-07T10:00:00Z";
const {
  openaiTimeoutMs,
  summaryTime: { totalMs, minCheckMs },
} = loadConfig(TEST_ENV);

/** Includes blank lines, indentation and trailing spaces, which must survive. */
const LINES = [
  "# PF ו-PC",
  "",
  String.raw`- ידוע כי $PC \subseteq PF$.  `,
  String.raw`  - נוכיח: $PC \subseteq PF \iff NP \subseteq P$.`,
  "",
  "סוף.",
];
const SUMMARY = LINES.join("\n");

/** SUMMARY with line 2 replaced, or removed when no text is given. */
function withLine2(...text: string[]): string {
  return [...LINES.slice(0, 2), ...text, ...LINES.slice(3)].join("\n");
}

/** 1M prompt tokens: $0.10 per call. */
const USAGE = {
  promptTokens: 1_000_000,
  cachedPromptTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
};

/** The first call returns SUMMARY, the check returns `check`. */
function setup(
  check: string,
  options: Parameters<typeof makeFakeAi>[0] = {},
  { env = {}, start = NOON }: { env?: Record<string, string>; start?: string } = {},
) {
  const ai = makeFakeAi({
    chatText: (request) => (isSummaryCheck(request) ? check : SUMMARY),
    ...options,
  });
  const store = new MemoryUsageStore();
  const clock = makeClock(start);
  const logs: string[] = [];
  const logger = { write: (line: string) => void logs.push(line) };
  const app = makeApp(ai, env, { store, now: clock.now, logger });

  const summarize = () =>
    app.inject({
      method: "POST",
      url: "/v1/summary",
      headers: AUTH,
      payload: { transcript: LECTURE },
    });
  const usageOn = async (day: string) => store.daily.get(`${await devUserId(store)}|${day}`);

  return { ai, store, clock, logs, summarize, usageOn };
}

function assertClose(actual: number | undefined, expected: number) {
  assert.ok(Math.abs((actual ?? 0) - expected) < 1e-9, `${actual} is not ${expected}`);
}

test("summary check: no corrections returns the summary unchanged", async () => {
  const { ai, summarize } = setup(summaryCheckReply());

  const res = await summarize();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, summary: SUMMARY });

  assert.equal(ai.chatCalls.length, 2);
  const check = ai.chatCalls[1];
  assert.ok(isSummaryCheck(check));
  assert.equal(check.json, true);
  assert.equal(check.reasoningEffort, "medium");
  assert.equal(check.maxCompletionTokens, 8000);

  // The delimited transcript comes first, then the numbered summary.
  const content = textOf(check.messages[1]);
  const numbered = LINES.map((line, index) => `${index}: ${line}`).join("\n");
  assert.ok(content.includes(`<<<TRANSCRIPT>>>\n${LECTURE}\n<<<END TRANSCRIPT>>>`));
  assert.ok(content.includes(`<<<SUMMARY>>>\n${numbered}\n<<<END SUMMARY>>>`));
  assert.ok(content.indexOf(LECTURE) < content.indexOf(numbered));
});

test("summary check: one corrected line, all others kept exactly", async () => {
  const text = "- זו שאלה פתוחה.";
  const { summarize } = setup(summaryCheckReply([{ line: 2, text }]));

  const res = await summarize();
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().summary, withLine2(text));
});

test("summary check: an empty text removes the line", async () => {
  for (const text of ["", "  "]) {
    const { summarize } = setup(summaryCheckReply([{ line: 2, text }]));

    // The blank lines that were not corrected stay.
    assert.equal((await summarize()).json().summary, withLine2());
  }
});

test("summary check: several corrections use the original line numbers", async () => {
  const { summarize } = setup(
    summaryCheckReply([
      { line: 5, text: "סוף מתוקן." },
      { line: 0, text: "" },
    ]),
  );

  assert.equal((await summarize()).json().summary, [...LINES.slice(1, 5), "סוף מתוקן."].join("\n"));
});

test("summary check: LaTeX backslashes survive, doubled or single", async () => {
  const text = String.raw`- פתוח: $PC \subseteq PF$, $A \nsubseteq B$, $\frac{1}{2}$.`;
  const doubled = summaryCheckReply([{ line: 2, text }]);
  // As the model sometimes writes it: one backslash in the raw JSON.
  const single = doubled.replaceAll("\\\\", "\\");
  assert.notEqual(single, doubled);

  for (const reply of [doubled, single]) {
    const { summarize } = setup(reply);
    assert.equal((await summarize()).json().summary, withLine2(text));
  }
});

const tooMany = Array.from({ length: MAX_SUMMARY_CORRECTIONS + 1 }, (_, line) => ({
  line,
  text: "x",
}));

for (const [name, reply] of [
  ["not JSON", "not json"],
  ["null", "null"],
  ["an array", "[]"],
  ["no corrections field", "{}"],
  ["corrections not an array", '{"corrections": {"line": 2, "text": "x"}}'],
  ["a null item", '{"corrections": [null]}'],
  ["a missing line", '{"corrections": [{"text": "x"}]}'],
  ["a line that is a string", '{"corrections": [{"line": "2", "text": "x"}]}'],
  ["a fractional line", '{"corrections": [{"line": 1.5, "text": "x"}]}'],
  ["a negative line", '{"corrections": [{"line": -1, "text": "x"}]}'],
  ["a line past the end", `{"corrections": [{"line": ${LINES.length}, "text": "x"}]}`],
  ["a missing text", '{"corrections": [{"line": 2}]}'],
  ["a text that is not a string", '{"corrections": [{"line": 2, "text": null}]}'],
  ["a text with a line break", summaryCheckReply([{ line: 2, text: "x\ny" }])],
  // Outside $ delimiters, JSON reads the single backslash of "\to" as a tab.
  ["a LaTeX command read as a tab", String.raw`{"corrections":[{"line":2,"text":"PC \to PF"}]}`],
  [
    "a duplicate line",
    summaryCheckReply([
      { line: 2, text: "x" },
      { line: 2, text: "y" },
    ]),
  ],
  [
    "one invalid correction next to a valid one",
    summaryCheckReply([
      { line: 2, text: "x" },
      { line: 99, text: "y" },
    ]),
  ],
] as const) {
  test(`summary check: invalid reply (${name}) keeps the original`, async () => {
    const { ai, summarize } = setup(reply);

    const res = await summarize();
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().summary, SUMMARY);
    assert.equal(ai.chatCalls.length, 2);
  });
}

test("summary check: more corrections than the maximum are all ignored", async () => {
  const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  const run = async (corrections: typeof tooMany) => {
    const { summarize } = setup("", {
      chatText: (request) => (isSummaryCheck(request) ? summaryCheckReply(corrections) : long),
    });
    return (await summarize()).json().summary as string;
  };

  assert.equal(await run(tooMany), long);
  assert.ok((await run(tooMany.slice(1))).startsWith("line 0\nx\n"));
});

test("summary check: removing every line keeps the original", async () => {
  const { summarize } = setup(summaryCheckReply(LINES.map((_, line) => ({ line, text: "" }))));

  assert.equal((await summarize()).json().summary, SUMMARY);
});

test("summary check: a provider error or timeout keeps the original, charged once", async () => {
  for (const errorKind of ["upstream_failed", "rate_limited", "timeout"] as const) {
    const { ai, summarize, usageOn } = setup("", {
      chatResult: (request) =>
        isSummaryCheck(request) ? { ok: false, errorKind, error: "boom" } : undefined,
    });

    const res = await summarize();
    assert.equal(res.statusCode, 200, errorKind);
    assert.equal(res.json().summary, SUMMARY);
    assert.equal(ai.chatCalls.length, 2);
    assert.equal((await usageOn("2026-12-07"))?.aiActions, 1);
  }
});

test("summary check: each call gets only the time left", async () => {
  const run = async (env: Record<string, string>) => {
    const timeouts: (number | undefined)[] = [];
    const { clock, summarize } = setup(
      summaryCheckReply(),
      {
        chatResult: (request: ChatRequest) => {
          timeouts.push(request.timeoutMs);
          clock.advanceMs(20_000);
          return undefined;
        },
      },
      { env },
    );
    assert.equal((await summarize()).statusCode, 200);
    return timeouts;
  };

  // The provider timeout caps the first call; the total budget caps both.
  assert.deepEqual(await run({}), [openaiTimeoutMs, totalMs - 20_000]);
  assert.deepEqual(await run({ OPENAI_TIMEOUT_MS: "90000" }), [totalMs, totalMs - 20_000]);
});

test("summary check: skipped when too little time is left", async () => {
  for (const [left, calls] of [
    [minCheckMs, 2],
    [minCheckMs - 1, 1],
    [-1, 1],
  ]) {
    const { ai, clock, summarize } = setup(summaryCheckReply(), {
      chatResult: (request) => {
        if (!isSummaryCheck(request)) {
          clock.advanceMs(totalMs - left);
        }
        return undefined;
      },
    });

    const res = await summarize();
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().summary, SUMMARY);
    assert.equal(ai.chatCalls.length, calls, `${left} ms left`);
  }
});

test("summary check: one AI action, the cost of both calls recorded", async () => {
  const { summarize, store, usageOn } = setup(summaryCheckReply(), { chatUsage: USAGE });

  assert.equal((await summarize()).statusCode, 200);
  const usage = await usageOn("2026-12-07");
  assert.equal(usage?.aiActions, 1);
  assertClose(usage?.estCostUsd, 0.2);
  assertClose(store.monthly.get("2026-12-01"), 0.2);
});

test("summary check: its cost goes to the day the action was charged to", async () => {
  // 23:59:50 Israel time; midnight passes during the first call.
  const { clock, summarize, usageOn } = setup(
    summaryCheckReply(),
    {
      chatUsage: USAGE,
      chatResult: () => {
        clock.advanceMs(20_000);
        return undefined;
      },
    },
    { start: "2026-12-07T21:59:50Z" },
  );

  assert.equal((await summarize()).statusCode, 200);
  assertClose((await usageOn("2026-12-07"))?.estCostUsd, 0.2);
  assert.equal(await usageOn("2026-12-08"), undefined);
});

test("summary: a failed first call is refunded and not checked", async () => {
  const { ai, summarize, usageOn } = setup("", {
    chatResult: { ok: false, errorKind: "timeout", error: "slow" },
  });

  assert.equal((await summarize()).statusCode, 504);
  assert.equal(ai.chatCalls.length, 1);
  assert.equal((await usageOn("2026-12-07"))?.aiActions, 0);
});

/** A claim as the check model writes it; the texts must never reach the logs. */
function claim(line: number, summaryStatus: string, lectureStatus: string) {
  return { line, claim: "SECRET_CLAIM", summaryStatus, lectureStatus, evidence: "SECRET_EVIDENCE" };
}

/** The numbers of the one summary_checked log line. */
function checkedLog(logs: string[]) {
  const entries = logs.map((line) => JSON.parse(line)).filter((e) => e.msg === "summary_checked");
  assert.equal(entries.length, 1);
  const { corrections, claims, unresolved } = entries[0];
  return { corrections, claims, unresolved };
}

test("summary check: claims are counted, and unresolved ones have no correction", async () => {
  const text = "- זו שאלה פתוחה.";
  const { logs, summarize } = setup(
    summaryCheckReply(
      [{ line: 2, text }],
      [
        // Wrong, but the line is corrected.
        claim(2, "known", "open"),
        // Wrong and not corrected: unresolved.
        claim(3, "known", "open"),
        claim(3, "proven", "assumed"),
        claim(5, "known", "unsupported"),
        // Nothing to correct.
        claim(3, "proven", "known"),
        claim(3, "known", "proven"),
        claim(3, "open", "unsupported"),
        claim(3, "assumed", "open"),
      ],
    ),
  );

  assert.equal((await summarize()).json().summary, withLine2(text));
  assert.deepEqual(checkedLog(logs), { corrections: 1, claims: 8, unresolved: 3 });
});

test("summary check: an empty list of claims is logged as zero", async () => {
  const { logs, summarize } = setup(summaryCheckReply([], []));

  assert.equal((await summarize()).json().summary, SUMMARY);
  assert.deepEqual(checkedLog(logs), { corrections: 0, claims: 0, unresolved: 0 });
});

for (const [name, claims] of [
  ["missing", undefined],
  ["null", null],
  ["not an array", { line: 2 }],
  ["a null item", [null]],
  ["a missing line", [{ summaryStatus: "known", lectureStatus: "open" }]],
  ["a line past the end", [claim(LINES.length, "known", "open")]],
  ["an unknown summary status", [claim(2, "unsupported", "open")]],
  ["an unknown lecture status", [claim(3, "known", "open"), claim(2, "known", "SECRET_STATUS")]],
] as const) {
  test(`summary check: unusable claims (${name}) are ignored, corrections apply`, async () => {
    const { logs, summarize } = setup(summaryCheckReply([{ line: 2, text: "x" }], claims));

    assert.equal((await summarize()).json().summary, withLine2("x"));
    assert.deepEqual(checkedLog(logs), {
      corrections: 1,
      claims: undefined,
      unresolved: undefined,
    });
    assert.doesNotMatch(logs.join(""), /SECRET/);
  });
}

test("summary check: claims, evidence and texts are never logged", async () => {
  const claims = [claim(3, "known", "open")];

  for (const corrections of [
    [{ line: 2, text: "SECRET_TEXT" }],
    // An invalid reply, logged as summary_check_failed.
    [{ line: 99, text: "SECRET_TEXT" }],
  ]) {
    const { logs, summarize } = setup(summaryCheckReply(corrections, claims));
    await summarize();

    const all = logs.join("");
    assert.match(all, /summary_check/);
    assert.doesNotMatch(all, /SECRET/);
    assert.ok(!all.includes(LECTURE) && !all.includes(LINES[2]));
  }
});

test("summary and its check: the reasoning effort is configurable and validated", () => {
  for (const [name, feature] of [
    ["SUMMARY_REASONING_EFFORT", "summary"],
    ["SUMMARY_CHECK_REASONING_EFFORT", "summaryCheck"],
  ] as const) {
    const settingsOf = (env: Record<string, string>) =>
      loadConfig({ ...TEST_ENV, ...env }).features[feature];

    assert.deepEqual(settingsOf({}), { effort: "medium", maxCompletionTokens: 8000 });
    for (const effort of ["none", "low", "medium", "high"]) {
      assert.equal(settingsOf({ [name]: effort }).effort, effort);
    }
    assert.throws(() => settingsOf({ [name]: "huge" }), new RegExp(name));
  }
});

test("summary: the first call uses the configured effort", async () => {
  const { ai, summarize } = setup(
    summaryCheckReply(),
    {},
    { env: { SUMMARY_REASONING_EFFORT: "high" } },
  );

  await summarize();
  assert.equal(ai.chatCalls[0].reasoningEffort, "high");
  assert.equal(ai.chatCalls[0].maxCompletionTokens, 8000);
});

test("summary check prompt: claims are asked for before corrections", () => {
  const system = textOf(buildSummaryCheckMessages("AAA", "BBB")[0]);

  assert.ok(system.includes('"claims": ['));
  assert.ok(system.indexOf('"claims": [') < system.indexOf('"corrections": ['));
});

test("summary prompt: only the transcript changes, and it comes last", () => {
  const [systemA, userA] = buildSummaryMessages("AAA").map(textOf);
  const [systemB, userB] = buildSummaryMessages("BBB").map(textOf);

  assert.equal(systemA, systemB);
  assert.equal(userA.replace("AAA", "BBB"), userB);
  assert.ok(userA.endsWith('"""\nAAA\n"""'));
  assert.ok(userA.includes("Never present an open question or an assumption as known."));
});
