// The OpenAI provider's timeouts and error texts, with a fake global fetch (no
// network).

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { createOpenAiChatProvider, createOpenAiTranscriptionProvider } from "../src/openai.js";
import { AUTH, devUserId, makeApp, makeFakeAi, makeWav } from "./helpers.js";

const REQUEST = {
  messages: [{ role: "user" as const, content: "q" }],
  reasoningEffort: "low" as const,
  maxCompletionTokens: 10,
};

/** Rejects like fetch does when its signal aborts. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    // Keeps the process alive: AbortSignal.timeout() alone does not.
    const keepAlive = setTimeout(() => reject(new Error("never aborted")), 5000);
    signal.addEventListener("abort", () => {
      clearTimeout(keepAlive);
      reject(signal.reason);
    });
  });
}

function fakeFetch(t: TestContext, respond: (signal: AbortSignal) => Promise<Response>) {
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) =>
    respond(init.signal as AbortSignal),
  );
}

test("openai chat: timeoutMs shortens the default timeout", async (t) => {
  fakeFetch(t, untilAborted);
  const provider = createOpenAiChatProvider("m", { apiKey: "k", timeoutMs: 60_000 });

  const result = await provider.complete({ ...REQUEST, timeoutMs: 20 });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.errorKind, "timeout");
});

test("openai chat: timeoutMs also covers reading the response body", async (t) => {
  fakeFetch(
    t,
    async (signal) =>
      ({ ok: true, status: 200, json: () => untilAborted(signal) }) as unknown as Response,
  );
  const provider = createOpenAiChatProvider("m", { apiKey: "k", timeoutMs: 60_000 });

  const result = await provider.complete({ ...REQUEST, timeoutMs: 20 });
  assert.equal(!result.ok && result.errorKind, "timeout");
});

test("openai chat: the default timeout still applies", async (t) => {
  fakeFetch(t, untilAborted);
  const provider = createOpenAiChatProvider("m", { apiKey: "k", timeoutMs: 20 });

  for (const timeoutMs of [undefined, 60_000]) {
    const result = await provider.complete({ ...REQUEST, timeoutMs });
    assert.equal(!result.ok && result.errorKind, "timeout");
  }
});

/** Stands for lecture text that OpenAI's reply quotes; it must never be logged. */
const SECRET = "SECRETLECTURE";

const PROVIDER_OPTIONS = { apiKey: "k", timeoutMs: 60_000 };

/**
 * Sends one chat and one transcription request, to the providers directly and
 * through the app, and checks that SECRET is in no returned error, log line or
 * response. Returns the provider errors.
 */
async function failBoth(t: TestContext, respond: () => Promise<Response>, status: number) {
  fakeFetch(t, respond);
  const chat = createOpenAiChatProvider("m", PROVIDER_OPTIONS);
  const transcription = createOpenAiTranscriptionProvider("m", PROVIDER_OPTIONS);
  const results = [await chat.complete(REQUEST), await transcription.transcribe(makeWav(1))];

  const logs: string[] = [];
  const store = new MemoryUsageStore();
  const app = makeApp(
    { ...makeFakeAi(), chat, transcription },
    {},
    { store, logger: { write: (line) => void logs.push(line) } },
  );
  const responses = [
    await app.inject({
      method: "POST",
      url: "/v1/ask",
      headers: AUTH,
      payload: { transcript: "t", question: "q" },
    }),
    await app.inject({
      method: "POST",
      url: "/v1/transcribe",
      headers: { ...AUTH, "content-type": "audio/wav" },
      payload: makeWav(1),
    }),
  ];

  assert.deepEqual(
    responses.map((response) => response.statusCode),
    [status, status],
  );

  const errors = results.map((result) => {
    assert.ok(!result.ok);
    return { errorKind: result.errorKind, error: result.error };
  });
  const logged = logs.map((line) => JSON.parse(line)).filter((entry) => entry.msg === "ai_error");

  // The log holds exactly the provider's error, so the check below covers it.
  assert.deepEqual(
    logged.map(({ errorKind, detail }) => ({ errorKind, error: detail })),
    errors,
  );

  const everything = [JSON.stringify(results), ...logs, ...responses.map((r) => r.body)].join("\n");
  assert.doesNotMatch(everything, new RegExp(SECRET));

  // Both reservations were refunded.
  const userId = await devUserId(store);
  const rows = [...store.daily].filter(([key]) => key.startsWith(userId)).map(([, row]) => row);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].aiActions, 0);
  assert.equal(rows[0].audioSeconds, 0);

  return errors;
}

test("openai errors: only the status, type and code of an error body are kept", async (t) => {
  const body = {
    error: { message: `Bad input: ${SECRET}`, type: "invalid_request_error", code: "bad.value-1" },
  };
  const errors = await failBoth(t, async () => Response.json(body, { status: 400 }), 502);
  const details = "type=invalid_request_error code=bad.value-1";

  assert.deepEqual(errors, [
    { errorKind: "upstream_failed", error: `OpenAI chat returned 400. ${details}` },
    { errorKind: "upstream_failed", error: `OpenAI transcription returned 400. ${details}` },
  ]);
});

test("openai errors: a type or code that is not a short identifier is dropped", async (t) => {
  const body = { error: { message: SECRET, type: `${SECRET} text`, code: SECRET.repeat(10) } };
  const errors = await failBoth(t, async () => Response.json(body, { status: 429 }), 503);

  assert.deepEqual(errors, [
    { errorKind: "rate_limited", error: "OpenAI chat returned 429." },
    { errorKind: "rate_limited", error: "OpenAI transcription returned 429." },
  ]);
});

test("openai errors: an error body that is not JSON is not kept", async (t) => {
  const errors = await failBoth(t, async () => new Response(SECRET, { status: 500 }), 502);

  assert.equal(errors[0].error, "OpenAI chat returned 500.");
});

test("openai errors: a broken JSON reply is not quoted", async (t) => {
  // The parser's own message does quote the reply.
  await assert.rejects(new Response(SECRET).json(), new RegExp(SECRET.slice(0, 5)));

  const errors = await failBoth(t, async () => new Response(SECRET), 502);

  for (const error of errors) {
    assert.deepEqual(error, {
      errorKind: "upstream_failed",
      error: "Error communicating with OpenAI.",
    });
  }
});

test("openai errors: a network failure keeps only its code", async (t) => {
  const failure = new TypeError(SECRET, {
    cause: Object.assign(new Error(SECRET), { code: "ECONNRESET" }),
  });
  const errors = await failBoth(t, () => Promise.reject(failure), 502);

  assert.equal(errors[0].error, "Error communicating with OpenAI (ECONNRESET).");
});
