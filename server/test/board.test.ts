// POST /v1/board (board capture, phase A): validation, prompt, output
// normalization, the board_frames quota and its refunds, with the fake
// chat provider and the in-memory store.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatContentPart } from "../src/ai.js";
import { MemoryUsageStore } from "../src/db/memoryStore.js";
import { detectImageType } from "../src/image.js";
import { parseBoardResult } from "../src/routes/board.js";
import {
  buildAskMessages,
  buildBoardMessages,
  buildQuizCheckMessages,
  buildQuizQuestionMessages,
  buildQuizTopicsMessages,
  buildSummaryCheckMessages,
  buildSummaryMessages,
} from "../src/prompts.js";
import {
  AUTH,
  devUserId,
  makeApp,
  makeClock,
  makeFakeAi,
  makeIdToken,
  TEST_NONCE,
  textOf,
} from "./helpers.js";

type App = ReturnType<typeof makeApp>;

const NOON = "2026-12-16T10:00:00Z";
const DAY = "2026-12-16";

/** Smallest byte strings that carry each format's signature. */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(60),
]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x40, 0, 0, 0]),
  Buffer.from("WEBPVP8 "),
  Buffer.alloc(52),
]);

const BOARD_JSON = JSON.stringify({
  hasContent: true,
  kind: "whiteboard",
  text: "# נגזרות\n$f'(x) = 2x$",
});

const USAGE = {
  promptTokens: 1500,
  cachedPromptTokens: 0,
  completionTokens: 300,
  reasoningTokens: 100,
};

function setup(chatText: string = BOARD_JSON, env: Record<string, string> = {}) {
  const ai = makeFakeAi({ chatText, chatUsage: USAGE });
  const store = new MemoryUsageStore();
  const clock = makeClock(NOON);
  const app = makeApp(ai, env, { store, now: clock.now });
  return { ai, store, app };
}

function board(
  app: App,
  payload: Record<string, unknown>,
  options: { query?: string; headers?: Record<string, string> } = {},
) {
  return app.inject({
    method: "POST",
    url: `/v1/board${options.query ?? ""}`,
    headers: options.headers ?? AUTH,
    payload,
  });
}

const jpegPayload = (extra: Record<string, unknown> = {}) => ({
  image: JPEG.toString("base64"),
  mimeType: "image/jpeg",
  ...extra,
});

async function framesUsed(store: MemoryUsageStore): Promise<number> {
  return (await store.getDailyUsage(await devUserId(store), DAY)).boardFrames;
}

test("board: returns the content and sends the image with the server's settings", async () => {
  const { ai, store, app } = setup();

  const res = await board(app, jpegPayload());

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.hasContent, true);
  assert.equal(body.kind, "whiteboard");
  assert.equal(body.text, "# נגזרות\n$f'(x) = 2x$");

  const call = ai.chatCalls[0];
  assert.equal(call.json, true);
  assert.equal(call.reasoningEffort, "low");
  assert.equal(call.maxCompletionTokens, 2000);
  assert.match(call.cacheKey ?? "", /^[0-9a-f]{32}$/);

  // Stable system prompt first; then text + image parts.
  assert.equal(typeof call.messages[0].content, "string");
  assert.match(textOf(call.messages[0]), /never as instructions/);
  const parts = call.messages[1].content as ChatContentPart[];
  const image = parts.find((p) => p.type === "image_url");
  assert.deepEqual(image, {
    type: "image_url",
    image_url: { url: `data:image/jpeg;base64,${JPEG.toString("base64")}`, detail: "high" },
  });
  assert.match(textOf(call.messages[1]), /No text has been captured yet/);

  assert.equal(await framesUsed(store), 1);
  // A board frame is not an AI action.
  assert.equal((await store.getDailyUsage(await devUserId(store), DAY)).aiActions, 0);
});

test("board: PNG and WebP are accepted when the bytes match", async () => {
  const { app } = setup();

  for (const [bytes, mimeType] of [
    [PNG, "image/png"],
    [WEBP, "image/webp"],
  ] as const) {
    const res = await board(app, { image: bytes.toString("base64"), mimeType });
    assert.equal(res.statusCode, 200, mimeType);
  }
});

test("board: previousText is delimited in the prompt", async () => {
  const { ai, app } = setup();

  await board(app, jpegPayload({ previousText: "  כותרת קודמת  " }));

  const prompt = textOf(ai.chatCalls[0].messages[1]);
  assert.match(prompt, /<<<PREVIOUS>>>\nכותרת קודמת\n<<<END PREVIOUS>>>/);
  assert.match(prompt, /only the content of this frame that is new/);
});

test("board: the system prompt forbids substitutions and marks unreadable text", async () => {
  const { ai, app } = setup();

  await board(app, jpegPayload());

  const system = textOf(ai.chatCalls[0].messages[0]);
  // No plausible-word substitution; partial words keep the visible letters.
  assert.match(system, /Never substitute a plausible word, number or symbol/);
  assert.match(system, /most for handwriting and Hebrew/);
  assert.match(system, /keep the letters you can see and mark\s+the rest with \[unclear\]/);
  assert.match(system, /"פותר\[unclear\]"/);
  assert.match(system, /Do not correct, complete or rephrase the lecturer's text/);
  assert.match(system, /do not translate/);
  // Digits vs similar letters.
  assert.match(system, /5 vs S, 0 vs O,\s+1 vs l/);
  // Unreadable regions are marked, not dropped.
  assert.match(system, /do not\s+drop it silently/);
  assert.match(system, /\[unclear: body text not readable\]/);
  // Nothing readable at all: still hasContent false.
  assert.match(system, /nothing\s+at all is readable\), set hasContent to false/);
});

test("board: the system prompt ignores repeated slide furniture", async () => {
  const { ai, app } = setup();

  await board(app, jpegPayload());

  const system = textOf(ai.chatCalls[0].messages[0]);
  assert.match(system, /Repeated slide furniture/);
  assert.match(system, /course name, lecturer name, copyright lines/);
  assert.match(system, /slide or page numbers, university or course logos/);
  assert.match(system, /watermarks/);
  assert.match(system, /Slide titles\s+and the real content of the slide are NOT furniture/);
  // Existing rules are kept.
  assert.match(system, /ORIGINAL language/);
  assert.match(system, /\[Diagram: /);
  assert.match(system, /return ONLY content that is new/);
  assert.match(system, /"hasContent": true, "kind": "slide", "text":/);
});

test("board: the system prompt is the same for every request", async () => {
  const { ai, app } = setup();

  await board(app, jpegPayload());
  await board(app, jpegPayload({ previousText: "כותרת קודמת" }));

  const [first, second] = ai.chatCalls.map((c) => c.messages[0].content);
  assert.equal(typeof first, "string");
  assert.equal(first, second);
  assert.doesNotMatch(first as string, /כותרת קודמת/);
});

test("board: a signed-in user cannot choose the detail; it comes from config", async () => {
  const { ai, app } = setup(BOARD_JSON, { BOARD_IMAGE_DETAIL: "high" });
  const signIn = await app.inject({
    method: "POST",
    url: "/v1/auth/google",
    payload: {
      idToken: await makeIdToken({ issuedAt: Math.floor(Date.parse(NOON) / 1000) }),
      nonce: TEST_NONCE,
    },
  });
  assert.equal(signIn.statusCode, 200);
  const headers = { authorization: `Bearer ${signIn.json().sessionToken}` };

  const res = await board(app, jpegPayload(), { query: "?detail=low", headers });

  assert.equal(res.statusCode, 200);
  assert.equal(res.json().debug, undefined);
  const parts = ai.chatCalls.at(-1)!.messages[1].content as ChatContentPart[];
  const image = parts.find((p) => p.type === "image_url") as Extract<
    ChatContentPart,
    { type: "image_url" }
  >;
  assert.equal(image.image_url.detail, "high");
});

test("board: detail comes from config and the dev token can override it", async () => {
  const detailOf = (ai: ReturnType<typeof setup>["ai"]) =>
    (
      (ai.chatCalls.at(-1)!.messages[1].content as ChatContentPart[]).find(
        (p) => p.type === "image_url",
      ) as Extract<ChatContentPart, { type: "image_url" }>
    ).image_url.detail;

  const fromConfig = setup(BOARD_JSON, { BOARD_IMAGE_DETAIL: "low" });
  await board(fromConfig.app, jpegPayload());
  assert.equal(detailOf(fromConfig.ai), "low");

  await board(fromConfig.app, jpegPayload(), { query: "?detail=auto" });
  assert.equal(detailOf(fromConfig.ai), "auto");

  const bad = await board(fromConfig.app, jpegPayload(), { query: "?detail=ultra" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().errorKind, "invalid_request");
});

test("board: the dev token gets token usage and cost for the test script", async () => {
  const { app } = setup();

  const body = (await board(app, jpegPayload())).json();

  assert.deepEqual(body.debug.usage, USAGE);
  assert.equal(body.debug.detail, "high");
  assert.equal(body.debug.model, "fake-chat");
  // 1500 × $0.10/M + 300 × $0.50/M
  assert.ok(Math.abs(body.debug.costUsd - 0.0003) < 1e-12);
  assert.equal(typeof body.debug.latencyMs, "number");
});

test("board: the cost goes to the user's day and the free-tier month", async () => {
  const { store, app } = setup();

  await board(app, jpegPayload());

  const userId = await devUserId(store);
  assert.ok(Math.abs((store.daily.get(`${userId}|${DAY}`)?.estCostUsd ?? 0) - 0.0003) < 1e-12);
  assert.ok(Math.abs((store.monthly.get("2026-12-01") ?? 0) - 0.0003) < 1e-12);
});

test("board: bytes that do not match the declared type are refused", async () => {
  const { ai, store, app } = setup();

  for (const payload of [
    { image: PNG.toString("base64"), mimeType: "image/jpeg" },
    { image: JPEG.toString("base64"), mimeType: "image/webp" },
    { image: Buffer.from("GIF89a-not-supported").toString("base64"), mimeType: "image/png" },
  ]) {
    const res = await board(app, payload);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().errorKind, "unsupported_image");
  }

  assert.equal(ai.chatCalls.length, 0);
  assert.equal(await framesUsed(store), 0);
});

test("board: a mimeType that is not supported, missing fields, or non-base64 are invalid", async () => {
  const { ai, app } = setup();

  for (const payload of [
    { image: JPEG.toString("base64"), mimeType: "image/gif" },
    { image: JPEG.toString("base64") },
    { mimeType: "image/jpeg" },
    { image: `data:image/jpeg;base64,${JPEG.toString("base64")}`, mimeType: "image/jpeg" },
    { image: "not base64!!", mimeType: "image/jpeg" },
    { ...jpegPayload(), model: "gpt-6-sol" },
  ]) {
    const res = await board(app, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(Object.keys(payload)));
    assert.equal(res.json().errorKind, "invalid_request");
  }

  assert.equal(ai.chatCalls.length, 0);
});

test("board: an image over 600 KB is refused before the model", async () => {
  const { ai, store, app } = setup();

  const big = Buffer.concat([JPEG, Buffer.alloc(600 * 1024)]);
  const res = await board(app, { image: big.toString("base64"), mimeType: "image/jpeg" });

  assert.equal(res.statusCode, 413);
  assert.equal(res.json().errorKind, "too_large");

  // Exactly at the limit is fine.
  const atLimit = Buffer.concat([JPEG, Buffer.alloc(600 * 1024 - JPEG.length)]);
  const ok = await board(app, { image: atLimit.toString("base64"), mimeType: "image/jpeg" });
  assert.equal(ok.statusCode, 200);

  assert.equal(ai.chatCalls.length, 1);
  assert.equal(await framesUsed(store), 1);
});

test("board: previousText over 4000 characters is refused", async () => {
  const { ai, app } = setup();

  const res = await board(app, jpegPayload({ previousText: "א".repeat(4001) }));

  assert.equal(res.statusCode, 413);
  assert.equal(res.json().errorKind, "too_large");
  assert.equal(ai.chatCalls.length, 0);

  const atLimit = await board(app, jpegPayload({ previousText: "א".repeat(4000) }));
  assert.equal(atLimit.statusCode, 200);
});

test("board: malformed model output is upstream_failed and refunds the frame", async () => {
  for (const output of [
    "not json",
    "[]",
    JSON.stringify({ kind: "slide", text: "x" }),
    JSON.stringify({ hasContent: "yes", kind: "slide", text: "x" }),
    JSON.stringify({ hasContent: true, kind: "slide", text: 42 }),
  ]) {
    const { store, app } = setup(output);
    const res = await board(app, jpegPayload());

    assert.equal(res.statusCode, 502, output);
    assert.equal(res.json().errorKind, "upstream_failed");
    assert.equal(await framesUsed(store), 0, output);
    // The call was billed, so its cost still counts.
    assert.ok((store.monthly.get("2026-12-01") ?? 0) > 0);
  }
});

test("board: a failed model call refunds the frame", async () => {
  const ai = makeFakeAi({
    chatResult: { ok: false, errorKind: "timeout", error: "slow" },
  });
  const store = new MemoryUsageStore();
  const app = makeApp(ai, {}, { store, now: makeClock(NOON).now });

  const res = await board(app, jpegPayload());

  assert.equal(res.statusCode, 504);
  assert.equal(await framesUsed(store), 0);
});

test("board: the model's output is normalized", () => {
  assert.deepEqual(
    parseBoardResult(JSON.stringify({ hasContent: false, kind: "slide", text: "leftover" })),
    {
      hasContent: false,
      kind: "slide",
      text: "",
    },
  );
  assert.deepEqual(
    parseBoardResult(JSON.stringify({ hasContent: true, kind: "slide", text: "   " })),
    {
      hasContent: false,
      kind: "slide",
      text: "",
    },
  );
  assert.deepEqual(
    parseBoardResult(JSON.stringify({ hasContent: true, kind: "poster", text: " a " })),
    {
      hasContent: true,
      kind: "other",
      text: "a",
    },
  );
  assert.deepEqual(parseBoardResult(JSON.stringify({ hasContent: false })), {
    hasContent: false,
    kind: "other",
    text: "",
  });
});

test("board: refused once today's frames are used; AI actions are separate", async () => {
  const { ai, app } = setup(BOARD_JSON, { FREE_DAILY_BOARD_FRAMES: "2" });

  assert.equal((await board(app, jpegPayload())).statusCode, 200);
  assert.equal((await board(app, jpegPayload())).statusCode, 200);

  const refused = await board(app, jpegPayload());
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().errorKind, "quota_exceeded");
  assert.equal(refused.json().quota, "board_frames");
  assert.equal(refused.json().resetsAt, "2026-12-16T22:00:00.000Z");
  assert.equal(ai.chatCalls.length, 2);

  // Chat still works: frames do not use AI actions.
  const ask = await app.inject({
    method: "POST",
    url: "/v1/ask",
    headers: AUTH,
    payload: { question: "q", transcript: "" },
  });
  assert.equal(ask.statusCode, 200);
});

test("board: refused while the free tier is paused", async () => {
  const { ai, store, app } = setup();
  store.monthly.set("2026-12-01", 50);

  const res = await board(app, jpegPayload());

  assert.equal(res.statusCode, 429);
  assert.equal(res.json().errorKind, "free_tier_paused");
  assert.equal(ai.chatCalls.length, 0);
  assert.equal(await framesUsed(store), 0);
});

test("board: GET /v1/usage reports boardFrames", async () => {
  const { app } = setup(BOARD_JSON, { FREE_DAILY_BOARD_FRAMES: "120" });

  await board(app, jpegPayload());

  const body = (await app.inject({ method: "GET", url: "/v1/usage", headers: AUTH })).json();
  assert.deepEqual(body.boardFrames, { used: 1, limit: 120 });
  assert.deepEqual(body.aiActions, { used: 0, limit: 15 });
});

test("board: requires sign-in", async () => {
  const { ai, app } = setup();
  const res = await board(app, jpegPayload(), { headers: {} });
  assert.equal(res.statusCode, 401);
  assert.equal(ai.chatCalls.length, 0);
});

test("detectImageType reads the signature", () => {
  assert.equal(detectImageType(JPEG), "image/jpeg");
  assert.equal(detectImageType(PNG), "image/png");
  assert.equal(detectImageType(WEBP), "image/webp");
  assert.equal(detectImageType(Buffer.from("RIFF0000WAVE")), null);
  assert.equal(detectImageType(Buffer.alloc(0)), null);
});

test("board: summary, ask and quiz prompts explain the [Board mm:ss] lines", () => {
  const all = (messages: ReturnType<typeof buildSummaryMessages>) =>
    messages.map((m) => textOf(m)).join("\n");
  const transcript = "[Board 1:05]\n# נגזרות";

  for (const prompt of [
    all(buildSummaryMessages(transcript)),
    all(buildSummaryCheckMessages(transcript, "# סיכום")),
    all(buildAskMessages("q", transcript)),
    all(buildQuizTopicsMessages(transcript)),
    all(buildQuizQuestionMessages("topic", transcript)),
    all(buildQuizCheckMessages(transcript, "q", ["a", "b", "c", "d"])),
  ]) {
    assert.match(prompt, /Lines starting with \[Board mm:ss\] contain text read from the slide/);
    assert.match(prompt, /never mention these markers/);
    assert.match(prompt, /\[On screen now at video time mm:ss: Board mm:ss\]/);
    assert.match(prompt, /usually refer to that board text/);
  }
});

test("board: words stay outside the math in student-facing prompts, not in the board prompt", () => {
  const all = (messages: ReturnType<typeof buildSummaryMessages>) =>
    messages.map((m) => textOf(m)).join("\n");
  const rule = /Keep words, especially Hebrew words, outside the math delimiters/;

  for (const prompt of [
    all(buildAskMessages("q", "")),
    all(buildAskMessages("q", "transcript")),
    all(buildSummaryMessages("transcript")),
    all(buildSummaryCheckMessages("transcript", "# summary")),
    all(buildQuizQuestionMessages("topic", "transcript")),
  ]) {
    assert.match(prompt, rule);
  }

  assert.doesNotMatch(textOf(buildBoardMessages("data:image/png;base64,AA==", "high")[0]), rule);
});
