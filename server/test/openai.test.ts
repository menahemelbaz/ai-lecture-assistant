// The OpenAI provider's timeouts, with a fake global fetch (no network).

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createOpenAiChatProvider } from "../src/openai.js";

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
