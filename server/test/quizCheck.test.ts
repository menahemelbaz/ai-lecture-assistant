// The check of every generated quiz question: acceptance, each rejection
// reason, the second attempt, slot refunds, the time budget and costs.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRequest } from "../src/ai.js";
import { loadConfig } from "../src/config.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import {
  AUTH,
  devUserId,
  isQuizCheck,
  makeApp,
  makeClock,
  makeFakeAi,
  quizCheckReply,
  TEST_ENV,
  textOf,
} from "./helpers.js";

const LECTURE = "היום נדבר על נגזרות ועל הקשר שלהן לשיפוע של פונקציה.";
const NOON = "2026-12-07T10:00:00Z";
const { totalMs, minSecondAttemptMs } = loadConfig(TEST_ENV).quizQuestionTime;

/** Option 1 is the marked answer. */
function makeQuestion(question: string) {
  return {
    question,
    options: [0, 1, 2, 3].map((i) => ({
      text: `option-text-${i}`,
      isCorrect: i === 1,
      explanation: `secret-explanation-${i}`,
    })),
  };
}

const FIRST = makeQuestion("first question?");
const SECOND = makeQuestion("second question?");

/** Counts refunds, which the used-slot counter alone cannot show. */
class CountingStore extends MemoryUsageStore {
  refunds = 0;

  override async refundQuizQuestion(quizSetId: string, userId: string): Promise<void> {
    this.refunds++;
    await super.refundQuizQuestion(quizSetId, userId);
  }
}

/** Generation returns FIRST, then SECOND; `checks` are the check replies in order. */
async function setup(checks: string[], options: Parameters<typeof makeFakeAi>[0] = {}) {
  const generated = [FIRST, SECOND].map((q) => JSON.stringify(q));
  const ai = makeFakeAi({
    chatText: (request) => (isQuizCheck(request) ? checks : generated).shift() ?? "unexpected call",
    ...options,
  });
  const store = new CountingStore();
  const clock = makeClock(NOON);
  const app = makeApp(ai, {}, { store, now: clock.now });
  const quizSetId = await store.createQuizSet(await devUserId(store), clock.now(), new Date(0));

  const ask = () =>
    app.inject({
      method: "POST",
      url: "/v1/quiz/question",
      headers: AUTH,
      payload: { quizSetId, transcript: LECTURE, topic: "נגזרות" },
    });
  const slotsUsed = () => store.quizSets.get(quizSetId)?.questionsUsed;

  return { ai, store, clock, ask, slotsUsed };
}

test("quiz check: a question accepted on the first try is returned", async () => {
  const { ai, store, ask, slotsUsed } = await setup([quizCheckReply([1])]);

  const res = await ask();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, enoughContent: true, ...FIRST });
  assert.equal(slotsUsed(), 1);
  assert.equal(store.refunds, 0);

  assert.equal(ai.chatCalls.length, 2);
  const check = ai.chatCalls[1];
  assert.ok(isQuizCheck(check));
  assert.equal(check.json, true);
  assert.equal(check.reasoningEffort, "medium");
  assert.equal(check.maxCompletionTokens, 4000);

  const prompt = check.messages.map(textOf).join("\n");
  assert.ok(prompt.includes(FIRST.question));
  assert.ok(prompt.includes("1: option-text-1"));
  assert.ok(!prompt.includes("isCorrect"));
  assert.ok(!prompt.includes("secret-explanation"));
});

test("quiz question: single-backslash LaTeX is repaired before the check", async () => {
  const option = String.raw`$NP \nsubseteq P$`;
  // The raw reply has one backslash, as the model sometimes writes it.
  const raw = JSON.stringify(FIRST).replace("option-text-1", () => option);
  const { ai, ask } = await setup([], {
    chatText: (request) => (isQuizCheck(request) ? quizCheckReply([1]) : raw),
  });

  const res = await ask();
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().options[1].text, option);
  assert.ok(!res.json().options[1].text.includes("\n"));
  assert.ok(textOf(ai.chatCalls[1].messages[1]).includes(`1: ${option}`));
});

for (const [name, reply] of [
  ["a different answer", quizCheckReply([2])],
  ["two answers", quizCheckReply([1, 2])],
  ["no answer", quizCheckReply([])],
  ["inconsistent with the lecture", quizCheckReply([1], false)],
]) {
  test(`quiz check: rejected (${name}), then accepted, uses one slot`, async () => {
    const { ai, store, ask, slotsUsed } = await setup([reply, quizCheckReply([1])]);

    const res = await ask();
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().question, SECOND.question);
    assert.equal(ai.chatCalls.length, 4);
    assert.equal(slotsUsed(), 1);
    assert.equal(store.refunds, 0);

    // The generator is told about the rejected question only the second time.
    assert.ok(!textOf(ai.chatCalls[0].messages[1]).includes("found unsuitable"));
    const retryPrompt = textOf(ai.chatCalls[2].messages[1]);
    assert.ok(retryPrompt.includes("found unsuitable"));
    assert.ok(retryPrompt.includes(FIRST.question));
  });
}

test("quiz check: rejected twice returns 502 and refunds the slot once", async () => {
  const { ai, store, ask, slotsUsed } = await setup([quizCheckReply([2]), quizCheckReply([])]);

  const res = await ask();
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().errorKind, "upstream_failed");
  assert.equal(ai.chatCalls.length, 4);
  assert.equal(slotsUsed(), 0);
  assert.equal(store.refunds, 1);
});

test("quiz check: a provider error or timeout still returns the question", async () => {
  for (const errorKind of ["upstream_failed", "rate_limited", "timeout"] as const) {
    const { ai, ask, slotsUsed } = await setup([], {
      chatResult: (request) =>
        isQuizCheck(request) ? { ok: false, errorKind, error: "boom" } : undefined,
    });

    const res = await ask();
    assert.equal(res.statusCode, 200, errorKind);
    assert.equal(res.json().question, FIRST.question);
    assert.equal(ai.chatCalls.length, 2);
    assert.equal(slotsUsed(), 1);
  }
});

test("quiz check: invalid check output still returns the question", async () => {
  for (const reply of [
    "not json",
    "null",
    "[]",
    "{}",
    '{"correctOptions": [2]}',
    '{"correctOptions": 2, "consistentWithLecture": true}',
    '{"correctOptions": [2], "consistentWithLecture": "false"}',
    '{"correctOptions": ["2"], "consistentWithLecture": true}',
    '{"correctOptions": [1.5], "consistentWithLecture": true}',
    '{"correctOptions": [4], "consistentWithLecture": true}',
    '{"correctOptions": [-1], "consistentWithLecture": true}',
    '{"correctOptions": [2, 2], "consistentWithLecture": true}',
  ]) {
    const { ai, ask, slotsUsed } = await setup([reply]);

    const res = await ask();
    assert.equal(res.statusCode, 200, reply);
    assert.equal(res.json().question, FIRST.question);
    assert.equal(ai.chatCalls.length, 2);
    assert.equal(slotsUsed(), 1);
  }
});

test("quiz check: a malformed or failed second question refunds the slot once", async () => {
  for (const [second, status] of [
    ["malformed", 502],
    ["timeout", 504],
  ] as const) {
    let generations = 0;
    const { store, ask, slotsUsed } = await setup([], {
      chatText: (request) =>
        isQuizCheck(request)
          ? quizCheckReply([2])
          : generations === 1
            ? JSON.stringify(FIRST)
            : "not json",
      chatResult: (request) =>
        !isQuizCheck(request) && ++generations === 2 && second === "timeout"
          ? { ok: false, errorKind: "timeout", error: "slow" }
          : undefined,
    });

    const res = await ask();
    assert.equal(res.statusCode, status, second);
    assert.equal(slotsUsed(), 0);
    assert.equal(store.refunds, 1);
  }
});

test("quiz check: each call gets only the time left", async () => {
  const timeouts: (number | undefined)[] = [];
  const spend = (request: ChatRequest) => {
    timeouts.push(request.timeoutMs);
    clock.advanceMs(3000);
    return undefined;
  };
  const { clock, ask } = await setup([quizCheckReply([2]), quizCheckReply([1])], {
    chatResult: spend,
  });

  assert.equal((await ask()).statusCode, 200);
  assert.deepEqual(timeouts, [totalMs, totalMs - 3000, totalMs - 6000, totalMs - 9000]);
});

test("quiz check: no time left for a second attempt returns 502 and refunds the slot", async () => {
  const { ai, store, clock, ask, slotsUsed } = await setup([quizCheckReply([2])], {
    chatResult: (request) => {
      if (isQuizCheck(request)) {
        clock.advanceMs(totalMs - minSecondAttemptMs + 1);
      }
      return undefined;
    },
  });

  const res = await ask();
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().errorKind, "upstream_failed");
  assert.equal(ai.chatCalls.length, 2);
  assert.equal(slotsUsed(), 0);
  assert.equal(store.refunds, 1);
});

test("quiz check: no time left for the check itself still returns the question", async () => {
  const { ai, clock, ask } = await setup([], {
    chatResult: () => {
      clock.advanceMs(totalMs);
      return undefined;
    },
  });

  assert.equal((await ask()).statusCode, 200);
  assert.equal(ai.chatCalls.length, 1);
});

test("quiz check: the cost of every call is recorded", async () => {
  const { store, ask } = await setup([quizCheckReply([2]), quizCheckReply([])], {
    chatUsage: {
      promptTokens: 1_000_000, // $0.10 per call
      cachedPromptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
    },
  });

  // Also when no question is returned: 2 questions + 2 checks.
  assert.equal((await ask()).statusCode, 502);
  assert.ok(Math.abs((store.monthly.get("2026-12-01") ?? 0) - 0.4) < 1e-9);
});

test("quiz check: the reasoning effort is configurable and validated", () => {
  const effortOf = (value: string) =>
    loadConfig({ ...TEST_ENV, QUIZ_CHECK_REASONING_EFFORT: value }).features.quizCheck.effort;

  assert.equal(effortOf("low"), "low");
  assert.throws(() => effortOf("huge"), /QUIZ_CHECK_REASONING_EFFORT/);
});
